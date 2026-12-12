package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
)

// assetBuildID identifies one build by its app.js bytes, so a browser can tell
// a redeploy from a cached page.
func assetBuildID(assets fs.FS) string {
	if assets == nil {
		return ""
	}
	file, err := assets.Open("app.js")
	if err != nil {
		return ""
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return ""
	}
	return hex.EncodeToString(hash.Sum(nil))[:16]
}

// buildStamp reports the running build. A page compares it with the build it
// loaded, and reloads when they differ.
func (s *Server) buildStamp(writer http.ResponseWriter, _ *http.Request) {
	body, err := json.Marshal(map[string]string{"id": s.buildID})
	if err != nil {
		http.Error(writer, "build unavailable", http.StatusInternalServerError)
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.Header().Set("Cache-Control", "no-store")
	writer.WriteHeader(http.StatusOK)
	_, _ = writer.Write(body)
}
