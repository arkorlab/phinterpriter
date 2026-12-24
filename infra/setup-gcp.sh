#!/usr/bin/env bash
# Prepares a Google Cloud project for the bot: Gemini on Google Cloud, reached without a stored key
# through Arkor's OIDC federation. Every step may be run again, and names its project explicitly,
# so gcloud's default project is left alone.
#
#   infra/setup-gcp.sh project    --project ID --billing-account XXXXXX-XXXXXX-XXXXXX [--organization N]
#   infra/setup-gcp.sh spend-cap  --project ID --billing-account XXXXXX-XXXXXX-XXXXXX --monthly-cap N
#   infra/setup-gcp.sh federation --project ID --arkor-team team_…
#   infra/setup-gcp.sh allow      --project ID --arkor-project project_…
#
# `spend-cap` is optional. Its amount is in the billing account's currency, at list prices, and
# Google pauses Gemini in the project for the rest of the month when it is reached.
set -euo pipefail

# Gemini on Google Cloud, in the Cloud Billing catalogue.
GEMINI_SERVICE="services/C7E2-9256-1C43"
POOL="arkor"
PROVIDER="arkor"

step="${1:-}"
[ $# -gt 0 ] && shift
project="" billing_account="" organization="" monthly_cap="" arkor_team="" arkor_project=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || { echo "$1 needs a value" >&2; exit 2; }
  case "$1" in
    --project) project="$2" ;;
    --billing-account) billing_account="$2" ;;
    --organization) organization="$2" ;;
    --monthly-cap) monthly_cap="$2" ;;
    --arkor-team) arkor_team="$2" ;;
    --arkor-project) arkor_project="$2" ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift 2
done

need() { # need <option> <value>
  [ -n "$2" ] || { echo "$step needs $1" >&2; exit 2; }
}

project_number() {
  gcloud projects describe "$project" --format='value(projectNumber)'
}

need --project "$project"
case "$step" in
  project)
    need --billing-account "$billing_account"
    if ! gcloud projects describe "$project" >/dev/null 2>&1; then
      parent=()
      [ -n "$organization" ] && parent=(--organization="$organization")
      gcloud projects create "$project" --name="Discord translator" \
        ${parent[@]+"${parent[@]}"} # an empty array is unbound to the bash of macOS
    fi
    gcloud billing projects link "$project" --billing-account="$billing_account" \
      --format='value(billingEnabled)'
    # Gemini, the token exchange that signs the bot in, and the free API `spend-cap` calls.
    gcloud services enable --project="$project" \
      aiplatform.googleapis.com iam.googleapis.com sts.googleapis.com billingbudgets.googleapis.com
    ;;
  spend-cap)
    need --billing-account "$billing_account"
    need --monthly-cap "$monthly_cap"
    [[ "$monthly_cap" =~ ^[1-9][0-9]*$ ]] || { echo "--monthly-cap takes a whole amount" >&2; exit 2; }
    name="Gemini spend cap ($project)"
    api="https://billingbudgets.googleapis.com/v1/billingAccounts/$billing_account/budgets"
    call() { # the token goes through a file descriptor, never onto a command line
      curl --silent --show-error --fail-with-body --max-time 30 \
        -H @<(printf 'Authorization: Bearer %s\n' "$(gcloud auth print-access-token)") \
        -H "x-goog-user-project: $project" -H 'Content-Type: application/json' "$@"
    }
    if call "$api?pageSize=100" | grep -qF "\"$name\""; then
      echo "the budget \"$name\" exists already; change it in the console" >&2
      exit 0
    fi
    call -X POST "$api" --data @- <<JSON
{
  "displayName": "$name",
  "budgetFilter": {
    "projects": ["projects/$(project_number)"],
    "services": ["$GEMINI_SERVICE"],
    "creditTypesTreatment": "EXCLUDE_ALL_CREDITS",
    "calendarPeriod": "MONTH"
  },
  "amount": { "specifiedAmount": { "units": "$monthly_cap" } },
  "thresholdRules": [
    { "thresholdPercent": 0.5 },
    { "thresholdPercent": 0.8 },
    { "thresholdPercent": 1.0 }
  ],
  "notificationsRule": { "enableProjectLevelRecipients": true },
  "spendCap": { "inputState": "CONFIGURED" }
}
JSON
    ;;
  federation)
    need --arkor-team "$arkor_team"
    if ! gcloud iam workload-identity-pools describe "$POOL" --project="$project" \
      --location=global >/dev/null 2>&1; then
      gcloud iam workload-identity-pools create "$POOL" --project="$project" --location=global \
        --display-name="Arkor"
    fi
    # Only this team's production deployments may exchange a token; `allow` says which project's.
    verb=create-oidc
    if gcloud iam workload-identity-pools providers describe "$PROVIDER" --project="$project" \
      --location=global --workload-identity-pool="$POOL" >/dev/null 2>&1; then
      verb=update-oidc
    fi
    gcloud iam workload-identity-pools providers "$verb" "$PROVIDER" --project="$project" \
      --location=global --workload-identity-pool="$POOL" \
      --issuer-uri="https://oidc.arkor.dev/$arkor_team" \
      --allowed-audiences="https://arkor.dev/$arkor_team" \
      --attribute-mapping="google.subject=assertion.project_id + ':' + assertion.environment" \
      --attribute-condition="assertion.owner_id == '$arkor_team' && assertion.environment == 'production'"
    echo "GCP_WIF_PROVIDER=//iam.googleapis.com/projects/$(project_number)/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER"
    ;;
  allow)
    need --arkor-project "$arkor_project"
    gcloud projects add-iam-policy-binding "$project" --condition=None \
      --role=roles/aiplatform.user --format='value(etag)' \
      --member="principal://iam.googleapis.com/projects/$(project_number)/locations/global/workloadIdentityPools/$POOL/subject/$arkor_project:production"
    ;;
  *)
    sed -n '2,12p' "$0" >&2
    exit 2
    ;;
esac
