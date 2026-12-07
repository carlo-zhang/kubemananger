package main

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math/big"
	"strings"
	"testing"
	"time"
)

func testCertificateData(t *testing.T, notBefore, notAfter time.Time, isCA bool) (string, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber:          big.NewInt(42),
		Subject:               pkix.Name{CommonName: "kubemanager-test"},
		Issuer:                pkix.Name{CommonName: "kubemanager-test"},
		NotBefore:             notBefore,
		NotAfter:              notAfter,
		IsCA:                  isCA,
		BasicConstraintsValid: true,
		KeyUsage:              x509.KeyUsageDigitalSignature,
	}
	if isCA {
		template.KeyUsage |= x509.KeyUsageCertSign
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	return base64.StdEncoding.EncodeToString(certPEM), base64.StdEncoding.EncodeToString(keyPEM)
}

func testKubeconfigDocument(t *testing.T, caData, clientData, keyData string) kubeconfigDocument {
	t.Helper()
	payload := fmt.Sprintf(`{
  "current-context":"ctx",
  "clusters":[{"name":"cluster-a","cluster":{"server":"https://127.0.0.1:6443","certificate-authority-data":%q}}],
  "contexts":[{"name":"ctx","context":{"cluster":"cluster-a","user":"admin","namespace":"default"}}],
  "users":[{"name":"admin","user":{"client-certificate-data":%q,"client-key-data":%q}}]
}`, caData, clientData, keyData)
	var document kubeconfigDocument
	if err := json.Unmarshal([]byte(payload), &document); err != nil {
		t.Fatal(err)
	}
	return document
}

func TestValidateKubeconfigDocumentCertificates(t *testing.T) {
	now := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	caData, _ := testCertificateData(t, now.Add(-time.Hour), now.Add(365*24*time.Hour), true)
	clientData, keyData := testCertificateData(t, now.Add(-time.Hour), now.Add(10*24*time.Hour), false)
	result, err := validateKubeconfigDocument(testKubeconfigDocument(t, caData, clientData, keyData), now)
	if err != nil {
		t.Fatal(err)
	}
	if !result.Valid || !result.FormatValid || !result.CertificatesValid {
		t.Fatalf("expected valid result: %+v", result)
	}
	if result.CurrentContext != "ctx" || result.Cluster != "cluster-a" || result.User != "admin" || result.Server != "https://127.0.0.1:6443" {
		t.Fatalf("unexpected references: %+v", result)
	}
	if len(result.Certificates) != 2 {
		t.Fatalf("expected two certificates, got %d", len(result.Certificates))
	}
	if result.Certificates[1].Status != "expiring" || result.Certificates[1].DaysRemaining != 10 {
		t.Fatalf("expected expiring client certificate, got %+v", result.Certificates[1])
	}
}

func TestValidateKubeconfigDocumentExpiredCertificate(t *testing.T) {
	now := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	caData, _ := testCertificateData(t, now.Add(-48*time.Hour), now.Add(-24*time.Hour), true)
	clientData, keyData := testCertificateData(t, now.Add(-time.Hour), now.Add(90*24*time.Hour), false)
	result, err := validateKubeconfigDocument(testKubeconfigDocument(t, caData, clientData, keyData), now)
	if err != nil {
		t.Fatal(err)
	}
	if result.Valid || result.CertificatesValid {
		t.Fatalf("expected expired certificate to invalidate result: %+v", result)
	}
	if result.Certificates[0].Status != "expired" || result.Certificates[0].DaysRemaining != -1 {
		t.Fatalf("unexpected expiry result: %+v", result.Certificates[0])
	}
}

func TestValidateKubeconfigDocumentRejectsMalformedCertificate(t *testing.T) {
	now := time.Now()
	_, keyData := testCertificateData(t, now.Add(-time.Hour), now.Add(24*time.Hour), false)
	_, err := validateKubeconfigDocument(testKubeconfigDocument(t, "not-base64", "", keyData), now)
	if err == nil || !strings.Contains(err.Error(), "certificate-authority-data") {
		t.Fatalf("expected CA format error, got %v", err)
	}
}

func TestValidateKubeconfigDocumentReportsFileReferences(t *testing.T) {
	var document kubeconfigDocument
	payload := `{
  "current-context":"ctx",
  "clusters":[{"name":"cluster-a","cluster":{"server":"https://example.test:6443","certificate-authority":"/tmp/ca.crt"}}],
  "contexts":[{"name":"ctx","context":{"cluster":"cluster-a","user":"admin"}}],
  "users":[{"name":"admin","user":{"client-certificate":"/tmp/client.crt","client-key":"/tmp/client.key"}}]
}`
	if err := json.Unmarshal([]byte(payload), &document); err != nil {
		t.Fatal(err)
	}
	result, err := validateKubeconfigDocument(document, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if result.Valid {
		t.Fatalf("expected external file references to require embedded credentials: %+v", result)
	}
	if len(result.externalFileReferences) != 3 || len(result.Warnings) < 3 {
		t.Fatalf("expected file reference warnings: %+v", result)
	}
}
