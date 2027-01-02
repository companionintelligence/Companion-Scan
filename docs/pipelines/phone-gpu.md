# Train a phone walk on your own GPU

Use this receiver for one private room. It runs the [trained room workflow](trained-phone-room.md) on the computer you choose. One pairing code allows a single accepted archive and access to that job's status, model and report while the receiver is running. Anyone with the code and network access can use it. Keep it between trusted devices. [Receiver and retry tests](../../scripts/video_room/test_phone_gpu.py)

## On the GPU computer

1. Install the [Python 3.12 room dependencies](video-room.md) and [Brush 0.3.0](trained-phone-room.md). Run from the Scan checkout in that environment. Choose a private folder outside your source checkout, cloud sync and web roots. Leave enough space for the original ZIP, decoded images, solver files and the trained model.
2. For a separate phone or headset, use **a private HTTPS origin you control** with a certificate trusted by that device. Have your private reverse proxy forward only `/v1/room` and its two result routes to `http://127.0.0.1:8765` on the GPU computer. Restrict network access to your devices. Preserve the origin and authorization headers, allow preflight, avoid caching or logging headers and bodies, and pass the original ZIP with its content length. Keep the receiver off the public internet. The receiver listens only on loopback. The `--origin` setting tells the phone which existing proxy to reach. It does not create a tunnel, certificate or DNS record. [Origin and loopback tests](../../scripts/video_room/test_phone_gpu.py)
3. Replace the example hostname below with the private origin. Use a fresh output path each time.

```sh
export BRUSH_BIN="$HOME/bin/brush_app"
mkdir -p -m 700 "$HOME/PrivateScan"
python -m scripts.video_room.phone_gpu "$HOME/PrivateScan/kitchen-01" \
    --origin https://gpu.example.invalid
```

For a browser on the GPU computer itself, omit `--origin` to use loopback. Allow local network access if your browser requests it. The default allowed browser origin is `https://scan.ci.computer`. For local development, use `--site http://localhost:5173` with your actual dev port. The code appears in the terminal. For local automation, `--pair-file` writes a new private file instead. Keep that file outside the output directory. [Receiver CLI and pairing tests](../../scripts/video_room/test_phone_gpu.py)

For a native build, opt in to its [exact origin](../../server/origin.ts). Repeat `--site` for every client you want to allow. For example, `--site capacitor://localhost --site https://scan.ci.computer` allows the iOS shell and the Scan website. Android uses `https://localhost`. Desktop uses `tauri://localhost`, `http://tauri.localhost` or `https://tauri.localhost`, depending on the build. Each client still needs the private code. These settings cannot grant operating system permissions or make a private proxy reachable. [Native origin tests](../../scripts/video_room/test_phone_gpu.py)

## On the phone

Use [Whole home](whole-home-capture.md) for a local walk. Keep one continuous room and camera track. Aim for overlapping high, counter-height and low passes, including both corners on each pass. Finish with ten distinct return views. The receiver accepts 18–480 photos in one track, up to 64 MiB of JPEGs. The [trainer](trained-phone-room.md) reserves the last ten before solving the training cameras. [Archive checks](../../scripts/video_room/test_phone_gpu.py) and [manifest checks](../../scripts/video_room/test_worker.py)

In a Scan build with **Train on my GPU**, choose the desired track in the map or local History. Copy the full code from your own GPU computer into **Private pairing code**. Include the address, the `#` and the secret after it. Keep the code out of chats, browser address bars, screenshots and logs. Verify that the displayed computer address is yours before choosing **Send and train**. The archive includes private photos and poses. If your phone cannot reach this computer, use the [private ZIP workflow](trained-phone-room.md) instead.

## Review or reconnect

Keep the computer awake and the receiver running. Closing the browser after acceptance leaves the job running. In [Room proposal](https://scan.ci.computer/room-proposal), choose **Open from my GPU** and enter the same code to check progress. A retry of the exact same ZIP returns its current status. A different ZIP requires a new receiver. A failed job also needs a new receiver. [Disconnect, concurrent retry and failure tests](../../scripts/video_room/test_phone_gpu.py)

The receiver publishes the matching `room.ply` and `quality.json` together in your output directory. A model that needs another pass is still available for review. Inspect the [image scores and directional warnings](trained-phone-room.md) before relying on it. The saved model can reveal private details. An image pass cannot verify clearances, coverage outside the photos or physical alignment. [Result integrity tests](../../scripts/video_room/test_phone_gpu.py)

Stop with Ctrl+C after downloading. The default six-hour timeout includes training and retrieval. Set `--ttl-minutes` to a value between 1 and 720 to change it. Stopping or expiry ends network access. The completed model and report stay on disk and can be opened together in Room proposal. The receiver uses a private temporary folder beside the output for the ZIP and training files. A forced stop or power loss can leave private temporary files. Inspect that folder locally after an interruption. [Receiver lifecycle](../../scripts/video_room/phone_gpu.py) and [expiry tests](../../scripts/video_room/test_phone_gpu.py)
