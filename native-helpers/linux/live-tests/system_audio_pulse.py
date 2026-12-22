"""Live checks of Linux system-audio capture with PulseAudio-protocol programs (paplay), which reach PipeWire through its pulse relay. They play audible tones and need a running PipeWire session with pipewire-pulse and paplay.

Usage: python3 system_audio_pulse.py <path to basil-linux-helper>
"""
import json, math, os, socket, struct, subprocess, sys, time

HELPER = sys.argv[1]
TONE = "/tmp/sysaudio-test/tone440.wav"
TONE_880 = "/tmp/sysaudio-test/tone880.wav"

import wave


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


os.makedirs("/tmp/sysaudio-test", exist_ok=True)
for path, hz in ((TONE, 440), (TONE_880, 880)):
    if not os.path.exists(path):
        make_tone(path, hz)
failures = []


def check(name, ok, detail=""):
    print(("PASS  " if ok else "FAIL  ") + name + (("  [" + detail + "]") if detail else ""))
    if not ok:
        failures.append(name)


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


helper = subprocess.Popen([HELPER, "--protocol", "basil-native-helper/v1", "--parent-pid", str(os.getpid())], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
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


def read_samples(sock, seconds):
    sock.settimeout(0.5)
    buf, out, end = b"", [], time.time() + seconds
    while time.time() < end:
        try:
            data = sock.recv(65536)
        except socket.timeout:
            continue
        buf += data
        while len(buf) >= 24:
            magic, stream, track, channels, rate100, ts, payload = struct.unpack("<IIBBHQI", buf[:24])
            if len(buf) < 24 + payload:
                break
            out.extend(struct.unpack("<%df" % (payload // 4), buf[24:24 + payload]))
            buf = buf[24 + payload:]
    return out


# Two PulseAudio-protocol clients: their PipeWire client is pipewire-pulse, so the program must come from the stream.
a = subprocess.Popen(["paplay", TONE])
b = subprocess.Popen(["paplay", TONE_880])
time.sleep(1.5)
groups = call("audio.listProcesses")["result"]["groups"]
everyone = {p["id"]: p for g in groups for p in g["processes"]}
print("listed:", json.dumps([{k: v for k, v in p.items() if k != "iconDataUrl"} for p in everyone.values()]))
check("the first PulseAudio program is listed under its own process id", a.pid in everyone, "pid %d" % a.pid)
check("the second PulseAudio program is listed separately", b.pid in everyone and a.pid != b.pid)
check("the relay daemon is not listed as a program", not any(p["name"] in ("pipewire-pulse", "pulseaudio") for p in everyone.values()))

started = call("audio.startStream", {"sampleRateHz": 16000, "captureMicrophone": False})["result"]
sock = socket.socket(socket.AF_UNIX)
sock.connect(started["socketPath"])
call("audio.startSystemAudio", {"streamId": started["streamId"], "mode": "selectedProcess", "pid": a.pid, "processName": everyone[a.pid]["name"], "backupDirectory": "/tmp/sysaudio-test/pulse"})
samples = read_samples(sock, 3.0)
wanted, unwanted = goertzel_power(samples, 440, 16000), goertzel_power(samples, 880, 16000)
check("only the chosen PulseAudio program is captured", wanted > 0.02 and unwanted < wanted * 0.01, "440=%.4f 880=%.6f" % (wanted, unwanted))
call("audio.stopSystemAudio", {"streamId": started["streamId"]})
call("audio.stopStream", {"streamId": started["streamId"]})
a.kill()
b.kill()
helper.stdin.close()
helper.wait(10)
check("the helper exits cleanly", helper.returncode == 0, str(helper.returncode))
print("FAILED: " + ", ".join(failures) if failures else "ALL PASSED")
sys.exit(1 if failures else 0)
