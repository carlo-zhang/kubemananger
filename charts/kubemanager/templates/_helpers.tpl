{{- define "kubemanager.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "kubemanager.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "kubemanager.databaseName" -}}
{{- printf "%s-%s" (include "kubemanager.fullname" .) .Values.database.type | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "kubemanager.serviceAccountName" -}}
{{- default (include "kubemanager.fullname" .) .Values.serviceAccount.name -}}
{{- end -}}

{{- define "kubemanager.authSecretName" -}}
{{- default (printf "%s-auth" (include "kubemanager.fullname" .)) .Values.auth.existingSecret -}}
{{- end -}}

{{- define "kubemanager.databaseSecretName" -}}
{{- default (printf "%s-database" (include "kubemanager.fullname" .)) .Values.database.auth.existingSecret -}}
{{- end -}}

{{- define "kubemanager.labels" -}}
app.kubernetes.io/name: {{ include "kubemanager.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{- end -}}

{{- define "kubemanager.selectorLabels" -}}
app.kubernetes.io/name: {{ include "kubemanager.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "kubemanager.databaseSelectorLabels" -}}
app.kubernetes.io/name: {{ include "kubemanager.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: database
{{- end -}}

{{- define "kubemanager.databaseImage" -}}
{{- $defaultRepository := ternary "postgres" "mysql" (eq .Values.database.type "postgres") -}}
{{- $defaultTag := ternary "16-alpine" "8.4" (eq .Values.database.type "postgres") -}}
{{- printf "%s:%s" (default $defaultRepository .Values.database.image.repository) (default $defaultTag .Values.database.image.tag) -}}
{{- end -}}

{{- define "kubemanager.validate" -}}
{{- if ne .Release.Namespace "kubemanager-system" -}}
  {{- fail "kubemanager v0.0.3 must be installed in namespace kubemanager-system" -}}
{{- end -}}
{{- if not .Values.auth.existingSecret -}}
  {{- if lt (len (.Values.auth.adminPassword | default "")) 12 -}}
    {{- fail "set auth.adminPassword (at least 12 characters) or auth.existingSecret" -}}
  {{- end -}}
  {{- if lt (len (.Values.auth.credentialKey | default "")) 32 -}}
    {{- fail "set auth.credentialKey (at least 32 characters) or auth.existingSecret" -}}
  {{- end -}}
{{- end -}}
{{- if .Values.database.enabled -}}
  {{- if not (has .Values.database.type (list "postgres" "mysql")) -}}
    {{- fail "database.type must be postgres or mysql when database.enabled=true" -}}
  {{- end -}}
  {{- if not .Values.database.auth.existingSecret -}}
    {{- if not (regexMatch "^[A-Za-z0-9_]+$" (.Values.database.auth.name | default "")) -}}
      {{- fail "database.auth.name must contain only letters, digits or underscores" -}}
    {{- end -}}
    {{- if not (regexMatch "^[A-Za-z0-9_]+$" (.Values.database.auth.user | default "")) -}}
      {{- fail "database.auth.user must contain only letters, digits or underscores" -}}
    {{- end -}}
    {{- if not (regexMatch "^[A-Za-z0-9_-]{12,}$" (.Values.database.auth.password | default "")) -}}
      {{- fail "set a URL-safe database.auth.password of at least 12 characters or database.auth.existingSecret" -}}
    {{- end -}}
    {{- if and (eq .Values.database.type "mysql") (not (regexMatch "^[A-Za-z0-9_-]{12,}$" (.Values.database.auth.rootPassword | default ""))) -}}
      {{- fail "set a URL-safe database.auth.rootPassword of at least 12 characters for MySQL" -}}
    {{- end -}}
  {{- end -}}
{{- else -}}
  {{- if ne (int .Values.replicaCount) 1 -}}
    {{- fail "SQLite hostPath mode requires replicaCount=1" -}}
  {{- end -}}
  {{- if not (and (hasPrefix "/" (.Values.storage.hostPath.path | default "")) (ne .Values.storage.hostPath.path "/")) -}}
    {{- fail "storage.hostPath.path must be an absolute directory other than /" -}}
  {{- end -}}
  {{- if empty .Values.storage.hostPath.nodeSelector -}}
    {{- fail "storage.hostPath.nodeSelector must pin SQLite to a labeled node" -}}
  {{- end -}}
{{- end -}}
{{- end -}}
