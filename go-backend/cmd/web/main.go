package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/joho/godotenv"
)

const tokenTTL = 8 * time.Hour

type App struct {
	goAPI       string
	dataDir     string
	distDir     string
	sessionKey  []byte
	adminPass   string
	catalog     []ServerVideo
	settings    SiteSettings
	revoked     map[string]bool
	loginLimits map[string]rateEntry
	viewLimits  map[string]rateEntry
	mu          sync.Mutex
}

func loadEnv() {
	for _, file := range []string{".env", "../.env"} {
		if err := godotenv.Load(file); err == nil {
			return
		} else if !os.IsNotExist(err) {
			fmt.Printf("Gagal membaca %s: %v\n", file, err)
		}
	}
}

type rateEntry struct {
	count   int
	resetAt time.Time
}

type TokenPayload struct {
	Sub  string `json:"sub"`
	Role string `json:"role"`
	JTI  string `json:"jti"`
	Exp  int64  `json:"exp"`
}

type ServerVideo struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	DurationSec  int    `json:"durationSec"`
	SizeLabel    string `json:"sizeLabel"`
	RawKey       string `json:"rawKey"`
	HLSURL       string `json:"hlsUrl"`
	LocalBlobID  string `json:"localBlobId,omitempty"`
	ThumbnailURL string `json:"thumbnailUrl"`
	Status       string `json:"status"`
	CreatedAt    string `json:"createdAt"`
	Views        int    `json:"views"`
	LastViewedAt string `json:"lastViewedAt,omitempty"`
}

type GoVideo struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	RawKey    string  `json:"raw_key"`
	HLSURL    *string `json:"hls_url"`
	Status    string  `json:"status"`
	CreatedAt string  `json:"created_at"`
}

type ThemeSettings struct {
	Mode            string `json:"mode"`
	BgColor         string `json:"bgColor"`
	SurfaceColor    string `json:"surfaceColor"`
	TextColor       string `json:"textColor"`
	AccentColor     string `json:"accentColor"`
	AccentTextColor string `json:"accentTextColor"`
	BorderRadius    string `json:"borderRadius"`
	FontFamily      string `json:"fontFamily"`
	GridColumns     int    `json:"gridColumns"`
}

type AdScript struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Placement  string            `json:"placement"`
	Src        string            `json:"src"`
	Async      bool              `json:"async"`
	DataAttrs  map[string]string `json:"dataAttrs"`
	InlineCode string            `json:"inlineCode,omitempty"`
	Enabled    bool              `json:"enabled"`
}

type AdSettings struct {
	Enabled            bool                `json:"enabled"`
	MonetagMetaContent string              `json:"monetagMetaContent"`
	CustomMetaTags     []map[string]string `json:"customMetaTags"`
	Scripts            []AdScript          `json:"scripts"`
}

type SiteSettings struct {
	SiteName     string        `json:"siteName"`
	SiteTagline  string        `json:"siteTagline"`
	HomeHeading  string        `json:"homeHeading"`
	EmptyText    string        `json:"emptyText"`
	ShowBrandDot bool          `json:"showBrandDot"`
	FooterText   string        `json:"footerText"`
	Theme        ThemeSettings `json:"theme"`
	Ads          AdSettings    `json:"ads"`
}

type QueueJob struct {
	ID         string `json:"id"`
	VideoID    string `json:"videoId"`
	Title      string `json:"title"`
	Stage      string `json:"stage"`
	Progress   int    `json:"progress"`
	Message    string `json:"message"`
	EnqueuedAt string `json:"enqueuedAt"`
	UpdatedAt  string `json:"updatedAt"`
}

type QueueSnapshot struct {
	Mode           string         `json:"mode"`
	GoAPIConnected bool           `json:"goApiConnected"`
	Counts         map[string]int `json:"counts"`
	Jobs           []QueueJob     `json:"jobs"`
}

func main() {
	loadEnv()
	port := envOr("PORT", "3000")
	goAPI := strings.TrimRight(envOr("GO_API_URL", "http://localhost:8080"), "/")
	dataDir := envOr("DATA_DIR", "/app/data")
	distDir := envOr("DIST_DIR", "/app/dist")
	secret := envOr("SESSION_SECRET", "")
	if secret == "" {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		secret = base64.RawURLEncoding.EncodeToString(b)
	}

	app := &App{
		goAPI: goAPI, dataDir: dataDir, distDir: distDir,
		sessionKey: []byte(secret), adminPass: strings.TrimSpace(os.Getenv("ADMIN_PASSWORD")),
		revoked: map[string]bool{}, loginLimits: map[string]rateEntry{},
		viewLimits: map[string]rateEntry{},
	}
	app.loadCatalog()
	app.loadSettings()

	r := chi.NewRouter()
	r.Get("/api/auth/status", app.authStatus)
	r.Post("/api/auth/login", app.login)
	r.Post("/api/auth/logout", app.logout)
	r.Get("/api/settings", app.getSettings)
	r.Patch("/api/admin/settings", app.requireAdmin(app.patchSettings))
	r.Get("/api/videos", app.publicVideos)
	r.Get("/api/videos/{id}/hls", app.hlsPlaylist)
	r.Get("/api/videos/{id}/hls-proxy", app.hlsProxy)
	r.Post("/api/videos/{id}/view", app.addView)
	r.Get("/api/admin/videos", app.requireAdmin(app.adminVideos))
	r.Get("/api/admin/queue", app.requireAdmin(app.queue))
	r.Get("/api/admin/analytics", app.requireAdmin(app.analytics))
	r.Post("/api/admin/videos/upload-url", app.requireAdmin(app.uploadURL))
	r.Post("/api/admin/videos", app.requireAdmin(app.createVideo))
	r.Post("/api/admin/videos/{id}/requeue", app.requireAdmin(app.requeue))
	r.Post("/api/admin/videos/{id}/cancel", app.requireAdmin(app.cancel))
	r.Patch("/api/admin/videos/{id}", app.requireAdmin(app.updateVideo))
	r.Delete("/api/admin/videos/{id}", app.requireAdmin(app.deleteVideo))
	r.NotFound(app.spaFallback)

	fmt.Println("Vid Go server running on :" + port)
	if err := http.ListenAndServe(":"+port, r); err != nil {
		panic(err)
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func (a *App) loadCatalog() {
	a.catalog = []ServerVideo{}
	path := filepath.Join(a.dataDir, "videos.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var items []ServerVideo
	if json.Unmarshal(raw, &items) == nil {
		a.catalog = items
	}
}

func (a *App) saveCatalog() {
	_ = os.MkdirAll(a.dataDir, 0700)
	raw, _ := json.MarshalIndent(a.catalog, "", "  ")
	_ = os.WriteFile(filepath.Join(a.dataDir, "videos.json"), raw, 0600)
}

func defaultSettings() SiteSettings {
	return SiteSettings{
		SiteName: "Vid", SiteTagline: "Video", HomeHeading: "Terbaru",
		EmptyText: "Belum ada video.", ShowBrandDot: true,
		Theme: ThemeSettings{Mode: "dark", BgColor: "#09090b", SurfaceColor: "#18181b", TextColor: "#f4f4f5", AccentColor: "#f4f4f5", AccentTextColor: "#09090b", BorderRadius: "md", FontFamily: "sans", GridColumns: 3},
		Ads:   AdSettings{CustomMetaTags: []map[string]string{}, Scripts: []AdScript{}},
	}
}

func (a *App) loadSettings() {
	a.settings = defaultSettings()
	raw, err := os.ReadFile(filepath.Join(a.dataDir, "settings.json"))
	if err != nil {
		return
	}
	var patch map[string]any
	if json.Unmarshal(raw, &patch) == nil {
		base, _ := json.Marshal(a.settings)
		var baseMap map[string]any
		_ = json.Unmarshal(base, &baseMap)
		mergeMap(baseMap, patch)
		merged, _ := json.Marshal(baseMap)
		_ = json.Unmarshal(merged, &a.settings)
	}
}

func mergeMap(dst, src map[string]any) {
	for k, v := range src {
		if sm, ok := v.(map[string]any); ok {
			if dm, ok := dst[k].(map[string]any); ok {
				mergeMap(dm, sm)
				continue
			}
		}
		dst[k] = v
	}
}

func (a *App) saveSettings() {
	_ = os.MkdirAll(a.dataDir, 0700)
	raw, _ := json.MarshalIndent(a.settings, "", "  ")
	_ = os.WriteFile(filepath.Join(a.dataDir, "settings.json"), raw, 0600)
}

func (a *App) authStatus(w http.ResponseWriter, r *http.Request) {
	payload := a.verifyBearer(r)
	writeJSON(w, 200, map[string]any{
		"configured":    a.adminPass != "",
		"authenticated": payload != nil,
		"role": func() any {
			if payload != nil {
				return "admin"
			}
			return nil
		}(),
		"exp": func() any {
			if payload != nil {
				return payload.Exp
			}
			return nil
		}(),
	})
}

func (a *App) login(w http.ResponseWriter, r *http.Request) {
	ip := r.RemoteAddr
	a.mu.Lock()
	entry := a.loginLimits[ip]
	if time.Now().After(entry.resetAt) {
		entry = rateEntry{resetAt: time.Now().Add(time.Minute)}
	}
	if entry.count >= 12 {
		a.mu.Unlock()
		writeError(w, 429, "Terlalu banyak percobaan login.")
		return
	}
	entry.count++
	a.loginLimits[ip] = entry
	a.mu.Unlock()
	if a.adminPass == "" {
		writeError(w, 503, "ADMIN_PASSWORD belum diatur.")
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || body.Password == "" {
		writeError(w, 400, "Masukkan kata sandi.")
		return
	}
	if !constantEqual(body.Password, a.adminPass) {
		writeError(w, 401, "Kata sandi salah.")
		return
	}
	payload := TokenPayload{Sub: "admin", Role: "admin", JTI: uuid.NewString(), Exp: time.Now().Add(tokenTTL).UnixMilli()}
	writeJSON(w, 200, map[string]any{"token": a.sign(payload), "role": "admin", "exp": payload.Exp})
}

func constantEqual(a, b string) bool {
	ha, hb := sha256.Sum256([]byte(a)), sha256.Sum256([]byte(b))
	return hmac.Equal(ha[:], hb[:])
}

func (a *App) sign(payload TokenPayload) string {
	body, _ := json.Marshal(payload)
	encoded := base64.RawURLEncoding.EncodeToString(body)
	mac := hmac.New(sha256.New, a.sessionKey)
	mac.Write([]byte(encoded))
	return encoded + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *App) verifyBearer(r *http.Request) *TokenPayload {
	header := r.Header.Get("Authorization")
	if !strings.HasPrefix(header, "Bearer ") {
		return nil
	}
	token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return nil
	}
	mac := hmac.New(sha256.New, a.sessionKey)
	mac.Write([]byte(parts[0]))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(expected), []byte(parts[1])) {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil
	}
	var payload TokenPayload
	if json.Unmarshal(raw, &payload) != nil || payload.Role != "admin" || payload.Exp <= time.Now().UnixMilli() {
		return nil
	}
	a.mu.Lock()
	revoked := a.revoked[payload.JTI]
	a.mu.Unlock()
	if revoked {
		return nil
	}
	return &payload
}

func (a *App) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a.verifyBearer(r) == nil {
			writeError(w, 401, "Sesi tidak valid atau sudah berakhir.")
			return
		}
		next(w, r)
	}
}

func (a *App) logout(w http.ResponseWriter, r *http.Request) {
	if p := a.verifyBearer(r); p != nil {
		a.mu.Lock()
		a.revoked[p.JTI] = true
		a.mu.Unlock()
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) getSettings(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, a.settings)
}

func (a *App) patchSettings(w http.ResponseWriter, r *http.Request) {
	var patch map[string]any
	if json.NewDecoder(r.Body).Decode(&patch) != nil {
		writeError(w, 400, "Body settings tidak valid.")
		return
	}
	raw, _ := json.Marshal(a.settings)
	var current map[string]any
	_ = json.Unmarshal(raw, &current)
	mergeMap(current, patch)
	merged, _ := json.Marshal(current)
	_ = json.Unmarshal(merged, &a.settings)
	a.saveSettings()
	writeJSON(w, 200, a.settings)
}

func (a *App) goRequest(ctx context.Context, method, endpoint string, body any) (*http.Response, error) {
	var reader io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.goAPI+endpoint, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 5 * time.Second}
	return client.Do(req)
}

func (a *App) goActive() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 700*time.Millisecond)
	defer cancel()
	res, err := a.goRequest(ctx, http.MethodGet, "/videos", nil)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	return res.StatusCode == 200
}

func (a *App) mapGoVideo(g GoVideo) ServerVideo {
	var prev *ServerVideo
	for i := range a.catalog {
		if a.catalog[i].ID == g.ID {
			prev = &a.catalog[i]
			break
		}
	}
	hls := ""
	if g.HLSURL != nil && *g.HLSURL != "" && g.Status == "ready" {
		hls = "/api/videos/" + url.PathEscape(g.ID) + "/hls"
	}
	v := ServerVideo{ID: g.ID, Title: g.Title, RawKey: g.RawKey, HLSURL: hls, Status: g.Status, CreatedAt: g.CreatedAt}
	if prev != nil {
		v.DurationSec, v.SizeLabel, v.LocalBlobID, v.ThumbnailURL, v.Views, v.LastViewedAt = prev.DurationSec, prev.SizeLabel, prev.LocalBlobID, prev.ThumbnailURL, prev.Views, prev.LastViewedAt
	}
	if v.Title == "" {
		v.Title = "Tanpa Judul"
	}
	if v.RawKey == "" {
		v.RawKey = "raw/" + g.ID + ".mp4"
	}
	if v.CreatedAt == "" {
		v.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if v.Status == "" {
		v.Status = "ready"
	}
	return v
}

func (a *App) goVideos(all bool) []GoVideo {
	endpoint := "/videos"
	if all {
		endpoint += "?status=all"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	res, err := a.goRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil || res.StatusCode != 200 {
		return nil
	}
	defer res.Body.Close()
	var items []GoVideo
	if json.NewDecoder(res.Body).Decode(&items) != nil {
		return nil
	}
	return items
}

func (a *App) publicVideos(w http.ResponseWriter, _ *http.Request) {
	items := []ServerVideo{}
	remoteIDs := map[string]bool{}
	for _, g := range a.goVideos(false) {
		v := a.mapGoVideo(g)
		if v.Status == "ready" {
			items = append(items, v)
			remoteIDs[v.ID] = true
		}
	}
	for _, v := range a.catalog {
		if v.Status == "ready" && !remoteIDs[v.ID] {
			items = append(items, v)
		}
	}
	writeJSON(w, 200, items)
}

func (a *App) adminVideos(w http.ResponseWriter, _ *http.Request) {
	items := []ServerVideo{}
	remoteIDs := map[string]bool{}
	for _, g := range a.goVideos(true) {
		v := a.mapGoVideo(g)
		items = append(items, v)
		remoteIDs[v.ID] = true
	}
	for _, v := range a.catalog {
		if !remoteIDs[v.ID] {
			items = append(items, v)
		}
	}
	writeJSON(w, 200, items)
}

func (a *App) ensureReady(id string) *ServerVideo {
	for i := range a.catalog {
		if a.catalog[i].ID == id && a.catalog[i].Status == "ready" {
			return &a.catalog[i]
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	res, err := a.goRequest(ctx, http.MethodGet, "/videos/"+url.PathEscape(id), nil)
	if err != nil || res.StatusCode != 200 {
		return nil
	}
	defer res.Body.Close()
	var g GoVideo
	if json.NewDecoder(res.Body).Decode(&g) != nil || g.Status != "ready" {
		return nil
	}
	v := a.mapGoVideo(g)
	found := false
	for i := range a.catalog {
		if a.catalog[i].ID == id {
			a.catalog[i] = v
			found = true
		}
	}
	if !found {
		a.catalog = append(a.catalog, v)
	}
	a.saveCatalog()
	return &v
}

func (a *App) addView(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	key := r.RemoteAddr + ":" + id
	a.mu.Lock()
	entry := a.viewLimits[key]
	if time.Now().After(entry.resetAt) {
		entry = rateEntry{resetAt: time.Now().Add(time.Minute)}
	}
	if entry.count >= 20 {
		a.mu.Unlock()
		writeError(w, 429, "Terlalu banyak permintaan.")
		return
	}
	entry.count++
	a.viewLimits[key] = entry
	a.mu.Unlock()
	if a.ensureReady(id) == nil {
		writeError(w, 404, "Video tidak ditemukan.")
		return
	}
	for i := range a.catalog {
		if a.catalog[i].ID == id {
			a.catalog[i].Views++
			a.catalog[i].LastViewedAt = time.Now().UTC().Format(time.RFC3339)
			a.saveCatalog()
			writeJSON(w, 200, map[string]any{"ok": true, "views": a.catalog[i].Views})
			return
		}
	}
	writeError(w, 404, "Video tidak ditemukan.")
}

func (a *App) analytics(w http.ResponseWriter, _ *http.Request) {
	catalog := append([]ServerVideo{}, a.catalog...)
	for _, g := range a.goVideos(true) {
		v := a.mapGoVideo(g)
		found := false
		for i := range catalog {
			if catalog[i].ID == v.ID {
				catalog[i] = v
				found = true
			}
		}
		if !found {
			catalog = append(catalog, v)
		}
	}
	sort.Slice(catalog, func(i, j int) bool { return catalog[i].Views > catalog[j].Views })
	total := 0
	rows := []map[string]any{}
	for _, v := range catalog {
		total += v.Views
		rows = append(rows, map[string]any{"id": v.ID, "title": v.Title, "watch": v.Views})
	}
	writeJSON(w, 200, map[string]any{"totalWatch": total, "videos": rows})
}

func (a *App) uploadURL(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title string `json:"title"`
	}
	if json.NewDecoder(r.Body).Decode(&body) != nil || strings.TrimSpace(body.Title) == "" {
		writeError(w, 400, "Judul video wajib diisi.")
		return
	}
	res, err := a.goRequest(r.Context(), http.MethodPost, "/videos/upload-url", map[string]string{"title": strings.TrimSpace(body.Title)})
	if err != nil || res.StatusCode != 200 {
		writeError(w, 503, "API Go tidak tersedia.")
		return
	}
	defer res.Body.Close()
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.Copy(w, res.Body)
}

func (a *App) createVideo(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if json.NewDecoder(r.Body).Decode(&body) != nil {
		writeError(w, 400, "Body video tidak valid.")
		return
	}
	id, _ := body["id"].(string)
	if id == "" {
		id = uuid.NewString()
	}
	title, _ := body["title"].(string)
	if strings.TrimSpace(title) == "" {
		writeError(w, 400, "Judul video wajib diisi.")
		return
	}
	rawKey, _ := body["rawKey"].(string)
	if rawKey == "" {
		rawKey = "raw/" + id + ".mp4"
	}
	status := "ready"
	if enqueue, _ := body["enqueue"].(bool); enqueue {
		status = "pending"
		res, err := a.goRequest(r.Context(), http.MethodPost, "/videos/"+url.PathEscape(id)+"/process", nil)
		if err == nil && res.StatusCode == 202 {
			status = "processing"
			res.Body.Close()
		}
	}
	v := ServerVideo{ID: id, Title: strings.TrimSpace(title), RawKey: rawKey, Status: status, CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	if d, ok := body["durationSec"].(float64); ok {
		v.DurationSec = int(d)
	}
	if s, ok := body["sizeLabel"].(string); ok {
		v.SizeLabel = s
	}
	if s, ok := body["localBlobId"].(string); ok {
		v.LocalBlobID = s
	}
	if s, ok := body["thumbnailUrl"].(string); ok {
		v.ThumbnailURL = s
	}
	a.catalog = append([]ServerVideo{v}, a.catalog...)
	a.saveCatalog()
	writeJSON(w, 201, v)
}

func (a *App) requeue(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	res, err := a.goRequest(r.Context(), http.MethodPost, "/videos/"+url.PathEscape(id)+"/process", nil)
	if err == nil && res.StatusCode == 202 {
		res.Body.Close()
		for i := range a.catalog {
			if a.catalog[i].ID == id {
				a.catalog[i].Status = "processing"
				a.saveCatalog()
				writeJSON(w, 200, map[string]any{"video": a.catalog[i], "remote": true})
				return
			}
		}
		writeJSON(w, 200, map[string]any{"video": map[string]any{"id": id, "status": "processing"}, "remote": true})
		return
	}
	writeError(w, 503, "API Go tidak tersedia.")
}

func (a *App) cancel(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	res, err := a.goRequest(r.Context(), http.MethodPost, "/videos/"+url.PathEscape(id)+"/cancel", nil)
	if err != nil || res.StatusCode != 200 {
		writeError(w, 503, "API Go tidak tersedia.")
		return
	}
	res.Body.Close()
	for i := range a.catalog {
		if a.catalog[i].ID == id {
			a.catalog[i].Status = "canceled"
			a.saveCatalog()
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": id, "remote": true})
}

func (a *App) updateVideo(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	for i := range a.catalog {
		if a.catalog[i].ID == id {
			if title, ok := body["title"].(string); ok && strings.TrimSpace(title) != "" {
				a.catalog[i].Title = strings.TrimSpace(title)
			}
			if status, ok := body["status"].(string); ok {
				a.catalog[i].Status = status
			}
			a.saveCatalog()
			writeJSON(w, 200, a.catalog[i])
			return
		}
	}
	writeError(w, 404, "Video tidak ditemukan.")
}

func (a *App) deleteVideo(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	res, err := a.goRequest(r.Context(), http.MethodDelete, "/videos/"+url.PathEscape(id), nil)
	if err != nil || (res.StatusCode != 200 && res.StatusCode != 404) {
		writeError(w, 503, "API Go tidak tersedia atau gagal menghapus object storage.")
		return
	}
	res.Body.Close()
	for i := range a.catalog {
		if a.catalog[i].ID == id {
			a.catalog = append(a.catalog[:i], a.catalog[i+1:]...)
			a.saveCatalog()
			break
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": id})
}

func (a *App) queue(w http.ResponseWriter, _ *http.Request) {
	connected := a.goActive()
	counts := map[string]int{"pending": 0, "processing": 0, "ready": 0, "failed": 0}
	jobs := []QueueJob{}
	for _, g := range a.goVideos(true) {
		v := a.mapGoVideo(g)
		if _, ok := counts[v.Status]; ok {
			counts[v.Status]++
		}
		if v.Status == "pending" || v.Status == "processing" {
			progress := 0
			if v.Status == "processing" {
				progress = 10
			}
			jobs = append(jobs, QueueJob{ID: "external-" + v.ID, VideoID: v.ID, Title: v.Title, Stage: v.Status, Progress: progress, Message: "Worker memproses video...", EnqueuedAt: v.CreatedAt, UpdatedAt: time.Now().UTC().Format(time.RFC3339)})
		}
	}
	writeJSON(w, 200, QueueSnapshot{Mode: "external", GoAPIConnected: connected, Counts: counts, Jobs: jobs})
}

func (a *App) hlsPlaylist(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	res, err := a.goRequest(r.Context(), http.MethodGet, "/videos/"+url.PathEscape(id)+"/hls", nil)
	if err != nil || res.StatusCode != 200 {
		writeError(w, 503, "Playlist HLS tidak tersedia.")
		return
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	storageURL := envOr("PUBLIC_S3_URL", envOr("S3_ENDPOINT", ""))
	bucket := envOr("S3_BUCKET", "")
	prefix := strings.TrimRight(storageURL, "/") + "/" + bucket + "/"
	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	for i, line := range lines {
		trim := strings.TrimSpace(line)
		if trim == "" || strings.HasPrefix(trim, "#") {
			continue
		}
		if prefix == "/" || !strings.HasPrefix(trim, prefix) {
			continue
		}
		lines[i] = "/api/videos/" + url.PathEscape(id) + "/hls-proxy?url=" + url.QueryEscape(trim)
	}
	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(strings.Join(lines, "\n")))
}

func (a *App) hlsProxy(w http.ResponseWriter, r *http.Request) {
	raw := r.URL.Query().Get("url")
	u, e := url.Parse(raw)
	storageURL := envOr("PUBLIC_S3_URL", envOr("S3_ENDPOINT", ""))
	c, e2 := url.Parse(storageURL)
	bucket := envOr("S3_BUCKET", "")
	if e != nil || e2 != nil || u.Scheme+"://"+u.Host != c.Scheme+"://"+c.Host || !strings.HasPrefix(u.Path, "/"+bucket+"/") {
		writeError(w, 400, "URL media tidak valid.")
		return
	}
	req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, u.String(), nil)
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	res, e := http.DefaultClient.Do(req)
	if e != nil || (res.StatusCode != 200 && res.StatusCode != 206) {
		writeError(w, 503, "Segmen video tidak dapat dijangkau.")
		return
	}
	defer res.Body.Close()
	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"} {
		if v := res.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, res.Body)
}

func (a *App) spaFallback(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeError(w, 404, "Endpoint tidak ditemukan.")
		return
	}
	path := filepath.Join(a.distDir, filepath.FromSlash(strings.TrimPrefix(r.URL.Path, "/")))
	if st, e := os.Stat(path); e == nil && !st.IsDir() {
		http.ServeFile(w, r, path)
		return
	}
	http.ServeFile(w, r, filepath.Join(a.distDir, "index.html"))
}
