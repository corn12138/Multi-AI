package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	maxAttachmentBytes     = 25 << 20 // 25 MB per file
	maxAttachmentsPerTurn  = 10
	maxInlineTextBytes     = 32 << 10 // 32 KB per text file inline
	maxTotalInlineBytes    = 96 << 10 // 96 KB total inline text per turn
	maxInlinePDFBytes      = 10 << 20 // 10 MB inline PDF for Anthropic / Gemini
	maxPreviewThumbnailLen = 2 << 20  // 2 MB max inline dataUrl in UI feed
)

type gatewayAttachment struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Mime string `json:"mime"`
	Size int64  `json:"size"`
	Path string `json:"path"`
	Kind string `json:"kind"` // "image" | "pdf" | "text" | "binary"
}

var extMimeOverrides = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif":  "image/gif",
	".pdf":  "application/pdf",
	".svg":  "image/svg+xml",
	".md":   "text/markdown",
	".txt":  "text/plain",
	".log":  "text/plain",
	".csv":  "text/csv",
	".tsv":  "text/tab-separated-values",
	".json": "application/json",
	".yaml": "application/yaml",
	".yml":  "application/yaml",
	".toml": "application/toml",
	".xml":  "application/xml",
	".html": "text/html",
	".css":  "text/css",
	".js":   "text/javascript",
	".mjs":  "text/javascript",
	".ts":   "text/typescript",
	".tsx":  "text/typescript",
	".jsx":  "text/javascript",
	".go":   "text/x-go",
	".rs":   "text/x-rust",
	".py":   "text/x-python",
	".sql":  "application/sql",
	".sh":   "text/x-shellscript",
}

func sanitizeAttachmentName(name, fallbackExt string) string {
	base := filepath.Base(strings.TrimSpace(strings.ReplaceAll(name, "\\", "/")))
	if base == "" || base == "." || base == "/" {
		base = "attachment" + fallbackExt
	}
	base = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, base)
	if utf8.RuneCountInString(base) > 120 {
		ext := filepath.Ext(base)
		stem := strings.TrimSuffix(base, ext)
		runes := []rune(stem)
		if len(runes) > 96 {
			stem = string(runes[:96])
		}
		base = stem + ext
	}
	return base
}

func classifyAttachment(name, declaredMime string, data []byte) (resolvedMime, kind, ext string) {
	ext = strings.ToLower(filepath.Ext(name))
	sniff := http.DetectContentType(data[:min(512, len(data))])
	if idx := strings.IndexByte(sniff, ';'); idx >= 0 {
		sniff = strings.TrimSpace(sniff[:idx])
	}
	declared := strings.ToLower(strings.TrimSpace(declaredMime))
	if idx := strings.IndexByte(declared, ';'); idx >= 0 {
		declared = strings.TrimSpace(declared[:idx])
	}

	// Trust magic bytes for core vision image types & PDF.
	switch {
	case sniff == "image/png":
		return "image/png", "image", first(extIfValid(ext, ".png"), ".png")
	case sniff == "image/jpeg":
		return "image/jpeg", "image", first(extIfValid(ext, ".jpg", ".jpeg"), ".jpg")
	case sniff == "image/gif":
		return "image/gif", "image", first(extIfValid(ext, ".gif"), ".gif")
	case sniff == "image/webp" || (len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP"):
		return "image/webp", "image", first(extIfValid(ext, ".webp"), ".webp")
	case sniff == "application/pdf" || bytes.HasPrefix(data, []byte("%PDF-")):
		return "application/pdf", "pdf", first(extIfValid(ext, ".pdf"), ".pdf")
	}

	if override := extMimeOverrides[ext]; override != "" {
		resolvedMime = override
	} else if declared != "" && declared != "application/octet-stream" {
		resolvedMime = declared
	} else if ext != "" {
		if m := mime.TypeByExtension(ext); m != "" {
			resolvedMime = strings.TrimSpace(strings.Split(m, ";")[0])
		}
	}
	if resolvedMime == "" {
		resolvedMime = sniff
	}
	if ext == "" {
		if exts, _ := mime.ExtensionsByType(resolvedMime); len(exts) > 0 {
			ext = exts[0]
		}
	}

	// Check if content is valid UTF-8 text (excluding NUL bytes) so code/logs/SVGs/CSVs are readable inline.
	if len(data) == 0 || (!bytes.ContainsRune(data[:min(8192, len(data))], 0) && utf8.Valid(data)) {
		return first(resolvedMime, "text/plain"), "text", ext
	}
	return first(resolvedMime, "application/octet-stream"), "binary", ext
}

func extIfValid(actual string, allowed ...string) string {
	for _, a := range allowed {
		if actual == a {
			return actual
		}
	}
	return ""
}

func (a *App) attachmentsDir() string {
	return filepath.Join(a.data, "attachments")
}

func (a *App) saveAttachmentBytes(rawName, declaredMime string, data []byte) M {
	check(len(data) <= maxAttachmentBytes, "单个附件不能超过 25 MB")
	resolvedMime, kind, ext := classifyAttachment(rawName, declaredMime, data)
	name := sanitizeAttachmentName(rawName, ext)
	if filepath.Ext(name) == "" && ext != "" {
		name += ext
	}
	id := "att-" + uid()
	dir := a.attachmentsDir()
	must(os.MkdirAll(dir, 0700))
	diskPath := filepath.Join(dir, id+ext)
	must(os.WriteFile(diskPath, data, 0600))
	created := now()
	a.exec("INSERT INTO attachments(id,name,mime,size,path,kind,created) VALUES(?,?,?,?,?,?,?)",
		id, name, resolvedMime, len(data), diskPath, kind, created)
	return a.attachmentDTO(M{
		"id":      id,
		"name":    name,
		"mime":    resolvedMime,
		"size":    int64(len(data)),
		"path":    diskPath,
		"kind":    kind,
		"created": created,
	}, data)
}

func (a *App) attachmentDTO(row M, rawBytes []byte) M {
	out := M{
		"id":   str(row["id"]),
		"name": str(row["name"]),
		"mime": str(row["mime"]),
		"size": int64(num(row["size"])),
		"kind": str(row["kind"]),
	}
	if str(row["kind"]) == "image" && int64(num(row["size"])) <= maxPreviewThumbnailLen {
		b := rawBytes
		if b == nil {
			b, _ = os.ReadFile(str(row["path"]))
		}
		if len(b) > 0 && len(b) <= maxPreviewThumbnailLen {
			out["previewUrl"] = "data:" + str(row["mime"]) + ";base64," + base64.StdEncoding.EncodeToString(b)
		}
	}
	return out
}

func (a *App) attachmentAction(m M) any {
	switch str(m["type"]) {
	case "attachment.stage":
		rawB64 := strings.TrimSpace(str(m["data"]))
		if idx := strings.Index(rawB64, ";base64,"); idx >= 0 {
			rawB64 = rawB64[idx+8:]
		}
		check(rawB64 != "", "未读取到文件数据")
		check(len(rawB64) <= (maxAttachmentBytes*4)/3+1024, "单个附件不能超过 25 MB")
		decoded, err := base64.StdEncoding.DecodeString(rawB64)
		check(err == nil, "附件编码无效")
		return a.saveAttachmentBytes(str(m["name"]), str(m["mime"]), decoded)

	case "attachment.pick":
		paths := list(m["paths"])
		out := []M{}
		check(len(paths) <= maxAttachmentsPerTurn, fmt.Sprintf("单次最多添加 %d 个附件", maxAttachmentsPerTurn))
		for _, p := range paths {
			clean := filepath.Clean(strings.TrimSpace(p))
			if clean == "" {
				continue
			}
			info, err := os.Stat(clean)
			check(err == nil && info.Mode().IsRegular(), "无法读取所选文件: "+filepath.Base(clean))
			check(info.Size() <= maxAttachmentBytes, fmt.Sprintf("文件「%s」超过 25 MB 限制", filepath.Base(clean)))
			f, err := os.Open(clean)
			must(err)
			data, rerr := io.ReadAll(io.LimitReader(f, maxAttachmentBytes+1))
			f.Close()
			must(rerr)
			out = append(out, a.saveAttachmentBytes(filepath.Base(clean), "", data))
		}
		return out

	case "attachment.get":
		id := str(m["attachmentId"])
		row := a.one("SELECT * FROM attachments WHERE id=?", id)
		check(row != nil, "附件不存在")
		return a.attachmentDTO(row, nil)
	}
	panic(fmt.Errorf("未知附件操作"))
}

func (q queries) linkAttachments(eventID int64, ids []string) {
	seen := map[string]bool{}
	pos := 0
	for _, rawID := range ids {
		aid := strings.TrimSpace(rawID)
		if aid == "" || seen[aid] {
			continue
		}
		seen[aid] = true
		check(pos < maxAttachmentsPerTurn, fmt.Sprintf("单条消息最多附加 %d 个文件", maxAttachmentsPerTurn))
		check(q.one("SELECT 1 FROM attachments WHERE id=?", aid) != nil, "所选附件已失效，请重新添加")
		q.exec("INSERT INTO event_attachments(eventId,attachmentId,position) VALUES(?,?,?)", eventID, aid, pos)
		pos++
	}
}

func (a *App) eventAttachmentsMap(eventIDs []int64) map[int64][]M {
	result := map[int64][]M{}
	if len(eventIDs) == 0 {
		return result
	}
	placeholders := make([]string, len(eventIDs))
	args := make([]any, len(eventIDs))
	for i, id := range eventIDs {
		placeholders[i] = "?"
		args[i] = id
	}
	rows := a.rows(`SELECT ea.eventId, att.* FROM event_attachments ea
		JOIN attachments att ON att.id = ea.attachmentId
		WHERE ea.eventId IN (`+strings.Join(placeholders, ",")+`)
		ORDER BY ea.eventId, ea.position`, args...)
	for _, r := range rows {
		eid := int64(num(r["eventId"]))
		result[eid] = append(result[eid], a.attachmentDTO(r, nil))
	}
	return result
}

func (a *App) gatewayAttachmentsForEvent(eventID int64) []gatewayAttachment {
	if eventID <= 0 {
		return nil
	}
	rows := a.rows(`SELECT att.* FROM event_attachments ea
		JOIN attachments att ON att.id = ea.attachmentId
		WHERE ea.eventId=? ORDER BY ea.position`, eventID)
	out := make([]gatewayAttachment, 0, len(rows))
	for _, r := range rows {
		p := str(r["path"])
		if st, err := os.Stat(p); err != nil || !st.Mode().IsRegular() {
			continue
		}
		out = append(out, gatewayAttachment{
			ID:   str(r["id"]),
			Name: str(r["name"]),
			Mime: str(r["mime"]),
			Size: int64(num(r["size"])),
			Path: p,
			Kind: str(r["kind"]),
		})
	}
	return out
}

func (a *App) latestTurnAttachments(taskID string) []gatewayAttachment {
	req := a.one("SELECT id FROM events WHERE taskId=? AND kind IN ('request','note','review') ORDER BY id DESC LIMIT 1", taskID)
	if req == nil {
		return nil
	}
	return a.gatewayAttachmentsForEvent(int64(num(req["id"])))
}

func formatByteSize(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

// formatAttachmentsContext builds rich text context so text/code files are immediately readable inline,
// and image/PDF/binary files expose their exact local path and metadata for both multimodal & tool-based models.
func formatAttachmentsContext(atts []gatewayAttachment) string {
	if len(atts) == 0 {
		return ""
	}
	var sections []string
	inlineUsed := 0
	for _, att := range atts {
		switch att.Kind {
		case "text":
			raw, err := os.ReadFile(att.Path)
			if err != nil {
				sections = append(sections, fmt.Sprintf("[附件文件: %s (%s, 路径: %s)]", att.Name, formatByteSize(att.Size), att.Path))
				continue
			}
			text := string(raw)
			if len(raw) <= maxInlineTextBytes && inlineUsed+len(raw) <= maxTotalInlineBytes {
				inlineUsed += len(raw)
				sections = append(sections, fmt.Sprintf("<attached_file name=%q mime=%q size=%q path=%q>\n%s\n</attached_file>",
					att.Name, att.Mime, formatByteSize(att.Size), att.Path, text))
			} else {
				lines := strings.Split(text, "\n")
				previewCount := min(100, len(lines))
				preview := cut(strings.Join(lines[:previewCount], "\n"), 8000)
				sections = append(sections, fmt.Sprintf("<attached_file_preview name=%q size=%q total_lines=\"%d\" path=%q note=\"文件较大，以下为前 %d 行预览；可直接使用 read_file 或 search_files 按路径读取完整内容\">\n%s\n</attached_file_preview>",
					att.Name, formatByteSize(att.Size), len(lines), att.Path, previewCount, preview))
			}
		case "image":
			sections = append(sections, fmt.Sprintf("[用户附图: %s (%s, %s, 本地路径: %s)]", att.Name, att.Mime, formatByteSize(att.Size), att.Path))
		case "pdf":
			sections = append(sections, fmt.Sprintf("[用户附 PDF 文档: %s (%s, 本地路径: %s)]", att.Name, formatByteSize(att.Size), att.Path))
		default:
			sections = append(sections, fmt.Sprintf("[用户附二进制文件: %s (%s, %s, 本地路径: %s)]", att.Name, att.Mime, formatByteSize(att.Size), att.Path))
		}
	}
	return "用户随本条消息附带的文件与图片：\n" + strings.Join(sections, "\n\n")
}
