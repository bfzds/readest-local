"""Check the merged Android manifest and merged assets for one build variant."""

import argparse
from pathlib import Path
import xml.etree.ElementTree as ET


ANDROID = "{http://schemas.android.com/apk/res/android}"


def verify(manifest: Path, assets: Path) -> None:
    root = ET.parse(manifest).getroot()

    def require(path, **attrs):
        for node in root.findall(path):
            if all(node.get(ANDROID + key) == value for key, value in attrs.items()):
                return node
        raise ValueError(f"{manifest}: missing {path} with {attrs}")

    for permission in ("FOREGROUND_SERVICE", "FOREGROUND_SERVICE_MEDIA_PLAYBACK", "POST_NOTIFICATIONS"):
        require("uses-permission", name=f"android.permission.{permission}")
    require("application/service", name="com.readest.native_tts.MediaPlaybackService",
            foregroundServiceType="mediaPlayback")
    require("application/receiver", name="androidx.media.session.MediaButtonReceiver")
    require("application/provider", name="com.readest.native_tts.MediaArtworkProvider",
            authorities=f"{root.get('package')}.mediaartwork", exported="false", grantUriPermissions="true")

    activity = require("application/activity", name=f"{root.get('package')}.MainActivity")
    formats = {}
    for intent_filter in activity.findall("intent-filter"):
        actions = {node.get(ANDROID + "name") for node in intent_filter.findall("action")}
        for node in intent_filter.findall("data"):
            formats.setdefault(node.get(ANDROID + "mimeType"), set()).update(actions)
    for mime in ("application/epub+zip", "application/pdf"):
        for action in ("VIEW", "SEND", "SEND_MULTIPLE"):
            if f"android.intent.action.{action}" not in formats.get(mime, set()):
                raise ValueError(f"{manifest}: missing {action} for {mime}")

    track = assets / "silence.mp3"
    if not track.is_file() or not track.stat().st_size:
        raise ValueError(f"Missing or empty media track: {track}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("assets", type=Path)
    args = parser.parse_args()
    verify(args.manifest, args.assets)
    print("Android media and file associations verified")
