"""Live checks of Linux system-audio capture over the helper protocol, with native PipeWire programs (pw-play). They play audible tones and need a running PipeWire session.

Usage: python3 system_audio.py <path to basil-linux-helper>
"""
import json, math, os, socket, struct, subprocess, sys, time, wave

HELPER = sys.argv[1]
OUT = "/tmp/sysaudio-test"
os.makedirs(OUT, exist_ok=True)
failures = []


def check(name, ok, detail=""):
    print(("PASS  " if ok else "FAIL  ") + name + (("  [" + detail + "]") if detail else ""))
    if not ok:
        failures.append(name)


def make_tone(path, hz, seconds=40, rate=48000):
    with wave.open(path, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = bytearray()
        for i in range(rate * seconds):
            v = int(0.5 * 32767 * math.sin(2 * math.pi * hz * i / rate))
            frames += struct.pack("<hh", v, v)
        w.writeframes(bytes(frames))


def goertzel_power(samples, hz, rate):
    n = len(samples)
    if n == 0:
        return 0.0
    k = 2 * math.cos(2 * math.pi * hz / rate)
    s1 = s2 = 0.0
    for x in samples:
        s0 = x + k * s1 - s2
        s2, s1 = s1, s0
    return (s1 * s1 + s2 * s2 - k * s1 * s2) / (n * n)


def rms(samples):
    return math.sqrt(sum(x * x for x in samples) / len(samples)) if samples else 0.0


make_tone(OUT + "/tone440.wav", 440)
make_tone(OUT + "/tone880.wav", 880)

helper = subprocess.Popen([HELPER, "--protocol", "basil-native-helper/v1", "--parent-pid", str(os.getpid())], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
notifications = []
next_id = [1]


def call(method, params=None):
    request_id = next_id[0]
    next_id[0] += 1
    helper.stdin.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}}) + "\n")
    helper.stdin.flush()
    while True:
        message = json.loads(helper.stdout.readline())
        if message.get("id") == request_id:
            return message
        notifications.append(message)


def read_frames(sock, seconds):
    sock.settimeout(0.5)
    buf = b""
    tracks = {}
    end = time.time() + seconds
    while time.time() < end:
        try:
            data = sock.recv(65536)
        except socket.timeout:
            continue
        if not data:
            break
        buf += data
        while len(buf) >= 24:
            magic, stream, track, channels, rate100, ts, payload = struct.unpack("<IIBBHQI", buf[:24])
            if len(buf) < 24 + payload:
                break
            body = buf[24:24 + payload]
            buf = buf[24 + payload:]
            tracks.setdefault(track, []).extend(struct.unpack("<%df" % (payload // 4), body))
    return tracks


def nodes_named(media_name):
    objs = json.loads(subprocess.run(["pw-dump"], capture_output=True, text=True).stdout)
    return sum(1 for o in objs if o.get("type") == "PipeWire:Interface:Node" and o.get("info", {}).get("props", {}).get("media.name") == media_name)


def mic_stream_exists():
    return nodes_named("Basil microphone") > 0


def capture_nodes():
    return nodes_named("Basil system audio")


def wav_info(path):
    with wave.open(path, "rb") as w:
        raw = w.readframes(w.getnframes())
        samples = [x / 32768.0 for x in struct.unpack("<%dh" % (len(raw) // 2), raw)]
        return w.getframerate(), w.getnchannels(), samples


hello = call("system.hello")["result"]
check("hello reports system audio capture as supported", hello["capabilities"].get("audioLoopback") == "supported", str(hello["capabilities"].get("audioLoopback")))

p440 = subprocess.Popen(["pw-play", OUT + "/tone440.wav"])
p880 = subprocess.Popen(["pw-play", OUT + "/tone880.wav"])
time.sleep(1.5)

# The program list.
groups = call("audio.listProcesses")["result"]["groups"]
print("groups:", json.dumps([{"id": g["id"], "title": g["title"], "n": len(g["processes"])} for g in groups]))
everyone = {p["id"]: p for g in groups for p in g["processes"]}
check("the 440 Hz player is listed", p440.pid in everyone, "pid %d in %s" % (p440.pid, sorted(everyone)))
check("the 880 Hz player is listed", p880.pid in everyone)
if p440.pid in everyone:
    entry = everyone[p440.pid]
    print("entry:", json.dumps({k: v for k, v in entry.items() if k != "iconDataUrl"}))
    check("the playing program is marked as producing audio", entry.get("audioActive") is True)
    check("the playing program is in the 'Currently Producing Audio' group", groups[0]["id"] == "active-audio" and entry in groups[0]["processes"])


def open_stream():
    started = call("audio.startStream", {"sampleRateHz": 16000, "captureMicrophone": False})["result"]
    sock = socket.socket(socket.AF_UNIX)
    sock.connect(started["socketPath"])
    return started, sock


# A system-audio-only stream opens no microphone.
started, sock = open_stream()
check("a stream started without the microphone reports it inactive", started["microphoneActive"] is False)
check("no Basil microphone stream exists in PipeWire", not mic_stream_exists())

# All output.
begun = call("audio.startSystemAudio", {"streamId": started["streamId"], "mode": "globalOutput", "backupDirectory": OUT + "/global"})["result"]
check("all-output capture names its source", begun["sourceName"] == "System Audio", begun["sourceName"])
frames = read_frames(sock, 3.0)
mix = frames.get(1, [])
check("frames arrive on track 1 and only track 1", list(frames.keys()) == [1], str(list(frames.keys())))
check("about three seconds of audio arrived", 2.0 * 16000 < len(mix) < 4.0 * 16000, str(len(mix)))
p440_power, p880_power = goertzel_power(mix, 440, 16000), goertzel_power(mix, 880, 16000)
check("the all-output mix carries both tones", p440_power > 0.01 and p880_power > 0.01, "440=%.4f 880=%.4f rms=%.3f" % (p440_power, p880_power, rms(mix)))
check("the capture stream exists while capturing", capture_nodes() >= 1, str(capture_nodes()))
call("audio.stopSystemAudio", {"streamId": started["streamId"]})
rate, channels, copied = wav_info(begun["backupFile"])
check("the backup is a 16 kHz mono WAV with the captured audio", (rate, channels) == (16000, 1) and abs(len(copied) - len(mix)) < 1600, "%d/%d samples, rate %d" % (len(copied), len(mix), rate))
check("the backup carries both tones", goertzel_power(copied, 440, 16000) > 0.01 and goertzel_power(copied, 880, 16000) > 0.01)
time.sleep(0.5)
check("stopping removes the capture stream from PipeWire", capture_nodes() == 0, str(capture_nodes()))


def capture_process(player, expect_hz, other_hz, label):
    begun = call("audio.startSystemAudio", {"streamId": started["streamId"], "mode": "selectedProcess", "pid": player.pid, "processName": "pw-play", "backupDirectory": OUT + "/" + label})["result"]
    frames = read_frames(sock, 3.0)
    samples = frames.get(1, [])
    wanted, unwanted = goertzel_power(samples, expect_hz, 16000), goertzel_power(samples, other_hz, 16000)
    check(label + ": the chosen program's tone is captured", wanted > 0.02, "%d Hz power %.4f, rms %.3f, %d samples" % (expect_hz, wanted, rms(samples), len(samples)))
    check(label + ": the other program's tone is not", unwanted < wanted * 0.01, "%d Hz power %.6f" % (other_hz, unwanted))
    call("audio.stopSystemAudio", {"streamId": started["streamId"]})
    return begun


begun = capture_process(p440, 440, 880, "only-440")
check("the file is named for the program", "pw-play-" in begun["backupFile"] and begun["sourceName"] == "pw-play", begun["backupFile"])
capture_process(p880, 880, 440, "only-880")

# A program that begins playing after the capture started is picked up.
late = subprocess.Popen(["sh", "-c", "sleep 2.5; exec pw-play " + OUT + "/tone440.wav"])
begun = call("audio.startSystemAudio", {"streamId": started["streamId"], "mode": "selectedProcess", "pid": late.pid, "processName": "pw-play", "backupDirectory": OUT + "/late"})["result"]
early = read_frames(sock, 1.5).get(1, [])
later = read_frames(sock, 3.0).get(1, [])
check("before the program plays there is silence or nothing", rms(early) < 0.01, "rms %.4f" % rms(early))
check("once the program starts playing its audio arrives", goertzel_power(later, 440, 16000) > 0.02, "power %.4f" % goertzel_power(later, 440, 16000))
call("audio.stopSystemAudio", {"streamId": started["streamId"]})

# Parameter errors reach the caller.
bad = call("audio.startSystemAudio", {"streamId": started["streamId"], "mode": "selectedProcess", "backupDirectory": OUT + "/bad"})
check("choosing a program without one is an error", "error" in bad and "must be chosen" in bad["error"]["message"], json.dumps(bad.get("error")))
check("a refused start leaves no stream attached", capture_nodes() == 0)

call("audio.stopStream", {"streamId": started["streamId"]})
for player in (p440, p880, late):
    player.kill()
    player.wait()
time.sleep(0.3)
helper.stdin.close()
helper.wait(10)
check("the helper exits cleanly", helper.returncode == 0, str(helper.returncode))
check("no capture stream is left in PipeWire", capture_nodes() == 0)
check("no failure notification was raised during normal use", not [n for n in notifications if n.get("method") == "audio.systemAudioFailed"], json.dumps(notifications))
stderr = helper.stderr.read().strip()
if stderr:
    print("helper stderr:", stderr)
print()
print("FAILED: " + ", ".join(failures) if failures else "ALL PASSED")
sys.exit(1 if failures else 0)
