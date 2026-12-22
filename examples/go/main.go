// Run on a server with go run main.go portrait.jpg. Each submission may incur a charge.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"regexp"
	"strings"
	"time"
)

const endpoint = "https://www.skincheck.pro/api/developer/v1/skin-analysis-pro"
const maxBytes = 8 * 1024 * 1024

func main() {
	if err := analyze(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("Pro analysis succeeded.")
}

func analyze() error {
	if len(os.Args) != 2 {
		return errors.New("supply one portrait path with go run main.go portrait.jpg")
	}
	key := os.Getenv("SKINCHECK_API_KEY")
	if !regexp.MustCompile(`^[!-~]+$`).MatchString(key) {
		return errors.New("set SKINCHECK_API_KEY on the server")
	}
	file, err := os.Open(os.Args[1])
	if err != nil {
		return errors.New("cannot open portrait")
	}
	defer file.Close()
	image, err := io.ReadAll(io.LimitReader(file, maxBytes+1))
	if err != nil || len(image) > maxBytes || http.DetectContentType(image) != "image/jpeg" {
		return errors.New("supply a readable JPEG up to 8 MiB")
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(image))
	if err != nil || size.Width <= 200 || size.Width >= 4096 || size.Height <= 200 || size.Height >= 4096 {
		return errors.New("each JPEG dimension must be 201 to 4095 pixels")
	}

	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="image"; filename="portrait.jpg"`},
		"Content-Type":        {"image/jpeg"},
	})
	if err != nil {
		return errors.New("cannot create image part")
	}
	if _, err := part.Write(image); err != nil || form.Close() != nil {
		return errors.New("cannot encode portrait")
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, &body)
	if err != nil {
		return errors.New("cannot prepare request")
	}
	req.GetBody = nil // A paid upload must not be replayed.
	req.Header.Set("Content-Type", form.FormDataContentType())
	req.Header.Set("skincheck-api-key", key)
	client := &http.Client{
		Timeout: 90 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("request interrupted, check the task before resubmitting")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP error %d", resp.StatusCode)
	}

	// Business errors can have arbitrary data, even on HTTP 200.
	var envelope struct {
		ErrorCode string          `json:"error_code"`
		Code      *int            `json:"code"`
		Data      json.RawMessage `json:"data"`
	}
	if json.NewDecoder(resp.Body).Decode(&envelope) != nil || envelope.Code == nil || envelope.ErrorCode == "" {
		return errors.New("unexpected response")
	}
	if envelope.ErrorCode != "OK" || *envelope.Code != 0 {
		return safeError(envelope.ErrorCode, key, "BUSINESS_ERROR")
	}
	var data struct {
		TaskID  string                     `json:"task_id"`
		Product string                     `json:"product"`
		Status  string                     `json:"status"`
		Result  map[string]json.RawMessage `json:"result"`
		Error   struct{ Code string }      `json:"error"`
	}
	if json.Unmarshal(envelope.Data, &data) != nil {
		return errors.New("unexpected task")
	}
	if data.Status == "failed" {
		return safeError(data.Error.Code, key, "TASK_FAILED")
	}
	if data.Status != "succeeded" || data.Product != "skin_analysis_pro" ||
		strings.TrimSpace(data.TaskID) == "" || data.Result == nil {
		return errors.New("unexpected Pro result")
	}
	// Use data.Result privately. Keep envelope.Data intact if requesting advice.
	return nil
}

func safeError(code, key, fallback string) error {
	if code == "OK" || !regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`).MatchString(code) || strings.Contains(code, key) {
		return errors.New(fallback)
	}
	return errors.New(code)
}
