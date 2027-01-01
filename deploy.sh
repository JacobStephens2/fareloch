#!/usr/bin/env bash
set -e

# Build frontend into dist/ (Apache DocumentRoot for fareloch.app
# and the macros.stephens.page alias)
npm ci
npm run build
npm run build:admin

echo "Web and administration builds ready in dist/ and dist-admin/."
