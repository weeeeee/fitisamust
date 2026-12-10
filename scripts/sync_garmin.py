"""
Automated Garmin Connect -> fitisamust.com sync bridge.

Pulls today's (or the last N days') Weight, Steps, and Sleep from Garmin Connect
and posts them to https://fitisamust.com/api/webhooks/garmin.

Requirements:
    pip install garminconnect

Environment variables (or .env file):
    GARMIN_EMAIL         Your Garmin Connect email
    GARMIN_PASSWORD      Your Garmin Connect password
    FITISAMUST_MEMBER_ID Your member ID on fitisamust.com (shown in the Garmin drawer)
    FITISAMUST_EMAIL     (Optional alternative to FITISAMUST_MEMBER_ID)
    FITISAMUST_WEBHOOK   (Optional) Defaults to https://fitisamust.com/api/webhooks/garmin
    SYNC_DAYS            (Optional) Number of days back to sync, default 2
"""

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

try:
    from garminconnect import Garmin
except ImportError:
    print("Missing dependency: install it with 'pip install garminconnect'")
    sys.exit(1)


def load_dotenv_file():
    env_path = Path(__file__).resolve().parent.parent / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def post_webhook(url, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "User-Agent": "fitisamust-garmin-sync/1.0"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def extract_weight_lbs(garmin, day_str):
    try:
        weigh_ins = garmin.get_weigh_ins(day_str, day_str)
        summaries = weigh_ins.get("dailyWeightSummaries") or []
        for s in summaries:
            latest = s.get("latestWeight") or {}
            grams = latest.get("weight")
            if grams and grams > 0:
                return round(grams / 453.59237, 1)
    except Exception:
        pass

    try:
        comp = garmin.get_body_composition(day_str)
        grams = (comp.get("totalAverage") or {}).get("weight")
        if grams and grams > 0:
            return round(grams / 453.59237, 1)
    except Exception:
        pass
    return None


def extract_steps(garmin, day_str):
    try:
        summary = garmin.get_user_summary(day_str)
        steps = summary.get("totalSteps")
        if steps is not None:
            return int(steps)
    except Exception:
        pass
    return None


def extract_sleep_hours(garmin, day_str):
    try:
        sleep = garmin.get_sleep_data(day_str)
        dto = sleep.get("dailySleepDTO") or {}
        sec = dto.get("sleepTimeSeconds")
        if sec and sec > 0:
            return round(sec / 3600.0, 2)
    except Exception:
        pass
    return None


def main():
    load_dotenv_file()

    garmin_email = os.environ.get("GARMIN_EMAIL", "").strip()
    garmin_password = os.environ.get("GARMIN_PASSWORD", "").strip()
    member_id = os.environ.get("FITISAMUST_MEMBER_ID", "").strip()
    member_email = os.environ.get("FITISAMUST_EMAIL", "").strip()
    webhook_url = os.environ.get(
        "FITISAMUST_WEBHOOK", "https://fitisamust.com/api/webhooks/garmin"
    ).strip()
    sync_days = max(1, int(os.environ.get("SYNC_DAYS", "2")))

    if not garmin_email or not garmin_password:
        print("Error: GARMIN_EMAIL and GARMIN_PASSWORD must be set.")
        sys.exit(1)
    if not member_id and not member_email:
        print("Error: Set FITISAMUST_MEMBER_ID or FITISAMUST_EMAIL.")
        sys.exit(1)

    print(f"Logging into Garmin Connect as {garmin_email}...")
    garmin = Garmin(garmin_email, garmin_password)
    garmin.login()

    today = date.today()
    for offset in range(sync_days - 1, -1, -1):
        day_str = (today - timedelta(days=offset)).isoformat()
        weight_lbs = extract_weight_lbs(garmin, day_str)
        steps = extract_steps(garmin, day_str)
        sleep_hours = extract_sleep_hours(garmin, day_str)

        if weight_lbs is None and steps is None and sleep_hours is None:
            print(f"{day_str}: no metrics found, skipping.")
            continue

        payload = {
            "source": "Garmin Connect",
            "logDate": day_str,
        }
        if member_id:
            payload["memberId"] = int(member_id)
        if member_email:
            payload["email"] = member_email
        if weight_lbs is not None:
            payload["weight_lbs"] = weight_lbs
        if steps is not None:
            payload["steps"] = steps
        if sleep_hours is not None:
            payload["sleepHours"] = sleep_hours

        try:
            res = post_webhook(webhook_url, payload)
            print(f"{day_str}: synced (weight={weight_lbs}, steps={steps}, sleep={sleep_hours}) -> {res.get('message', 'ok')}")
        except urllib.error.HTTPError as e:
            print(f"{day_str}: HTTP {e.code} -> {e.read().decode('utf-8', errors='ignore')}")
            sys.exit(1)


if __name__ == "__main__":
    main()
