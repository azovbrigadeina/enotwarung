#!/usr/bin/env bash
# Deploy Warung Mak Enot ke Cloud Run (project enot-warung).
# Prasyarat:
#   1. Billing aktif di project enot-warung (console.cloud.google.com -> Billing)
#   2. gcloud terautentikasi: gcloud auth login && gcloud config set project enot-warung
#   3. Secret AUTH_SECRET sudah dibuat (script ini otomatis buat bila belum)
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-enot-warung}"
REGION="${REGION:-asia-southeast2}"          # Jakarta
SERVICE_NAME="${SERVICE_NAME:-warung-enot}"
REPO_NAME="${REPO_NAME:-warung-repo}"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO_NAME}/${SERVICE_NAME}:latest"

GCLOUD="${GCLOUD:-gcloud}"
if [ -x "$HOME/gcloud/google-cloud-sdk/bin/gcloud" ]; then
  GCLOUD="$HOME/gcloud/google-cloud-sdk/bin/gcloud"
fi

echo "==> Project: ${PROJECT_ID}, Region: ${REGION}, Service: ${SERVICE_NAME}"

# 1. Aktifkan API yang dibutuhkan
echo "==> Mengaktifkan API..."
$GCLOUD services enable cloudbuild.googleapis.com run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com --project="${PROJECT_ID}"

# 2. Service account untuk runtime Cloud Run
SA_NAME="${SERVICE_NAME}-runtime"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
if ! $GCLOUD iam service-accounts describe "${SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "==> Membuat service account ${SA_EMAIL}..."
  $GCLOUD iam service-accounts create "${SA_NAME}" \
    --display-name="Warung Enot Cloud Run Runtime" --project="${PROJECT_ID}"
fi

# 3. Role: akses Firestore & pemakai ADC di runtime
echo "==> Memberi role Firestore & lainnya..."
for ROLE in roles/datastore.user roles/cloudsql.client; do
  $GCLOUD projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${SA_EMAIL}" --role="${ROLE}" --quiet >/dev/null
done

# 4. Secret AUTH_SECRET (dibuat otomatis kalau belum ada)
if ! $GCLOUD secrets describe auth-secret --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "==> Membuat secret auth-secret..."
  openssl rand -base64 48 | tr -d '\n' | $GCLOUD secrets create auth-secret \
    --data-file=- --project="${PROJECT_ID}"
  $GCLOUD secrets add-iam-policy-binding auth-secret \
    --member="serviceAccount:${SA_EMAIL}" --role="roles/secretmanager.secretAccessor" \
    --project="${PROJECT_ID}" --quiet >/dev/null
fi

# 5. Repository Artifact Registry
if ! $GCLOUD artifacts repositories describe "${REPO_NAME}" \
    --location="${REGION}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "==> Membuat Artifact Registry repo..."
  $GCLOUD artifacts repositories create "${REPO_NAME}" \
    --repository-format=docker --location="${REGION}" --project="${PROJECT_ID}"
fi

# 6. Build & push image
echo "==> Build image (Cloud Build)..."
$GCLOUD builds submit --tag "${IMAGE}" --project="${PROJECT_ID}"

# 7. Deploy ke Cloud Run
echo "==> Deploy ke Cloud Run..."
$GCLOUD run deploy "${SERVICE_NAME}" \
  --image="${IMAGE}" \
  --region="${REGION}" \
  --service-account="${SA_EMAIL}" \
  --allow-unauthenticated \
  --set-env-vars="FIREBASE_PROJECT_ID=${PROJECT_ID},NODE_ENV=production" \
  --set-secrets="AUTH_SECRET=auth-secret:latest" \
  --min-instances=0 --max-instances=2 \
  --memory=512Mi --cpu=1 \
  --project="${PROJECT_ID}"

URL=$($GCLOUD run services describe "${SERVICE_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --format='value(status.url)')
echo ""
echo "✅ Deploy selesai: ${URL}"
echo "   Catatan: allow-unauthenticated dipakai karena app punya login PIN sendiri (JWT)."
