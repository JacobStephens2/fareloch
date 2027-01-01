#!/usr/bin/env bash
set -e

cd server
npm ci
npm run build
sudo systemctl restart macros-api

echo "Server deployed."
