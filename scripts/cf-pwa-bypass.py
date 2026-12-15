#!/usr/bin/env python3
"""Let Chrome install Shepherdr behind Cloudflare Access.

Access answers every path with a login redirect when a request carries no
cookie. Chrome's installability check fetches the manifest and icons that way,
so it sees HTML instead of the manifest and refuses to install.

This script adds one Access application covering the static PWA files, with a
Bypass policy. The hostname, the app shell and every API path stay protected.

Usage:
  CF_ACCESS_TOKEN=... python3 scripts/cf-pwa-bypass.py [--dry-run]

The token needs Account -> Access: Apps and Policies -> Edit, and
Account -> Account Settings -> Read.
"""

import json
import os
import sys
import urllib.error
import urllib.request

ACCOUNT_ID = os.environ.get("CF_ACCOUNT_ID", "7bffcaa3380380cbad0913e22eda7821")
HOST = os.environ.get("CF_ACCESS_HOST", "shepherdr.idlan.xyz")
APP_NAME = "Shepherdr PWA assets"

PATHS = [
    "/manifest.webmanifest",
    "/service-worker.js",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-192.png",
    "/icon-maskable-512.png",
    "/screenshot-home.png",
    "/screenshot-chat.png",
]


def call(token, method, path, body=None):
    url = "https://api.cloudflare.com/client/v4" + path
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Authorization", "Bearer " + token)
    request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        return json.load(error)


def main():
    token = os.environ.get("CF_ACCESS_TOKEN", "")
    dry_run = "--dry-run" in sys.argv
    if not token:
        print("Set CF_ACCESS_TOKEN first.", file=sys.stderr)
        return 1

    apps = call(token, "GET", f"/accounts/{ACCOUNT_ID}/access/apps")
    if not apps.get("success"):
        print("Cannot list Access apps:", apps.get("errors"), file=sys.stderr)
        return 1

    destinations = [{"type": "public", "uri": HOST + path} for path in PATHS]
    desired = {
        "name": APP_NAME,
        "type": "self_hosted",
        "destinations": destinations,
        "policies": [
            {
                "name": "Bypass static PWA files",
                "decision": "bypass",
                "include": [{"everyone": {}}],
                "precedence": 1,
            }
        ],
    }

    existing = next((app for app in apps.get("result") or [] if app.get("name") == APP_NAME), None)
    if dry_run:
        print(json.dumps(desired, indent=2))
        print("existing:", existing.get("id") if existing else "none")
        print("covered hostname app:", [app.get("name") for app in apps.get("result") or []])
        return 0

    if existing:
        result = call(token, "PUT", f"/accounts/{ACCOUNT_ID}/access/apps/{existing['id']}", desired)
    else:
        result = call(token, "POST", f"/accounts/{ACCOUNT_ID}/access/apps", desired)
    if not result.get("success"):
        print("Access refused the change:", result.get("errors"), file=sys.stderr)
        return 1

    app = result.get("result") or {}
    print("Application:", app.get("name"), app.get("id"))
    print("Destinations:", [d.get("uri") for d in (app.get("destinations") or [])])
    print()
    print("Now check without cookies:")
    for path in PATHS[:2]:
        print(f"  curl -sI https://{HOST}{path} | head -1")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
