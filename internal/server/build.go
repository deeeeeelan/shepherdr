package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
)

// assetBuildID identifies one build by the bytes it serves. Both bundle files
// count, because a stylesheet-only deploy is still a new build.
func assetBuildID(assets fs.FS) string {
	if assets == nil {
		return ""
	}
	hash := sha256.New()
	read := 0
	for _, name := range []string{"app.js", "app.css"} {
		file, err := assets.Open(name)
		if err != nil {
			continue
		}
		if _, err := io.Copy(hash, file); err != nil {
			file.Close()
			return ""
		}
		file.Close()
		read += 1
	}
	if read == 0 {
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
