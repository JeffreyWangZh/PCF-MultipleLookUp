#!/bin/bash
# ============================================================
# jw9j MultiLookup PCF - Build & Deploy Script
# Supports: China 21Vianet (21V) Dynamics 365 Environment
# ============================================================
# Usage:
#   ./deploy.sh [environment-url] [--managed]
#
# Examples:
#   ./deploy.sh https://myorg.crm.dynamics.cn
#   ./deploy.sh https://myorg.crm.dynamics.cn --managed
#
# Prerequisites:
#   - pac CLI installed: npm install -g @microsoft/powerplatform-cli
#   - node >= 16
#   - npm >= 8
# ============================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_URL="${1:-}"
MANAGED="${2:-}"
BUILD_DIR="$SCRIPT_DIR/out/controls/MultiLookup"

echo "============================================="
echo "  jw9j MultiLookup PCF - Deploy Tool"
echo "  Designed for Dynamics 365 21V (China)"
echo "============================================="
echo ""

# ---- Step 1: Build ----
echo "[1/4] Building PCF control..."
cd "$SCRIPT_DIR"
npm run build 2>&1
echo "✅ Build complete"
echo ""

# ---- Step 2: Validate ----
echo "[2/4] Validating build output..."
if [ ! -d "$BUILD_DIR" ]; then
  echo "❌ Build output not found at: $BUILD_DIR"
  echo "   Run 'npm run build' first."
  exit 1
fi
echo "✅ Build output validated"
echo ""

# ---- Step 3: Check pac CLI ----
echo "[3/4] Checking pac CLI..."
if ! command -v pac &>/dev/null; then
  echo "❌ pac CLI not found!"
  echo "   Please install Power Platform CLI."
  echo "   Mac/Linux: dotnet tool install --global Microsoft.PowerApps.CLI.Tool"
  echo "   Windows: Use MSI or dotnet tool."
  exit 1
fi
echo ""

# ---- Step 4: Authenticate & Deploy ----
echo "[4/4] Deploying to environment..."

if [ -z "$ENV_URL" ]; then
  echo "❌ Environment URL required."
  echo "   Usage: ./deploy.sh https://yourorg.crm.dynamics.cn"
  exit 1
fi

# Detect 21V environment
if [[ "$ENV_URL" == *".dynamics.cn"* ]]; then
  echo "🌏 Detected: China 21Vianet (21V) environment"
  echo "   Auth Cloud: China"
  
  # Authenticate with China cloud
  pac auth create \
    --url "$ENV_URL" \
    --cloud China \
    --name "jw9j_21V_Auth"
else
  echo "🌍 Detected: Global environment"
  pac auth create \
    --url "$ENV_URL" \
    --name "jw9j_Global_Auth"
fi

echo ""
echo "📤 Pushing PCF control..."
pac pcf push \
  --publisher-prefix jw9j \
  --environment "$ENV_URL"

echo ""
echo "============================================="
echo "✅ Deployment complete!"
echo "   Environment: $ENV_URL"
echo "   Control: jw9j.MultiLookup v1.0.0"
echo "============================================="
echo ""
echo "Next steps:"
echo "  1. Open Power Apps Maker Portal"
echo "  2. Navigate to your Model-Driven App form"
echo "  3. Add the 'MultiLookup' PCF field to a Text field"
echo "  4. Configure properties:"
echo "     - targetEntity: e.g. account"
echo "     - displayFields: e.g. name,accountnumber"
echo "     - searchField: e.g. name"
echo "     - relationshipType: nn | 1n | field"
echo "     - relationshipName: your relationship schema name"
