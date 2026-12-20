"""Stock English speech and localized lip motion, entirely inside OpenShell."""

import ctypes as C
import cv2
import numpy as np
from PIL import Image

MODEL = "/usr/local/share/yunet.onnx"


def mouth(rgb):
    # Detect at a fixed scale. YuNet returns two eye, nose and two mouth points.
    h, w = rgb.shape[:2]
    scale = 480 / max(h, w)
    image = cv2.resize(rgb, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    detector = cv2.FaceDetectorYN.create(MODEL, "", image.shape[1::-1], 0.80, 0.3)
    _, faces = detector.detect(cv2.cvtColor(image, cv2.COLOR_RGB2BGR))
    if faces is None or len(faces) != 1:
        return None
    points = faces[0, 10:14].reshape(2, 2) / scale
    left, right = sorted(points, key=lambda p: p[0])
    distance = np.linalg.norm(right - left)
    if not (20 <= distance <= min(h, w) * 0.55 and right[0] - left[0] > 0.8 * distance):
        return None
    return left, right


# espeak-ng/speak_lib.h, espeak_EVENT. The last union has eight bytes.
class Event(C.Structure):
    _fields_ = [
        ("kind", C.c_int),
        ("uid", C.c_uint),
        ("position", C.c_int),
        ("length", C.c_int),
        ("ms", C.c_int),
        ("sample", C.c_int),
        ("data", C.c_void_p),
        ("name", C.c_char * 8),
    ]


def speak(text, speed, voice):
    engine = C.CDLL("libespeak-ng.so.1")
    rate = engine.espeak_Initialize(2, 0, None, 1)  # synchronous, phoneme events
    if rate <= 0 or engine.espeak_SetVoiceByName(b"en-us"):
        raise RuntimeError("Speech engine unavailable")
    engine.espeak_SetParameter(1, speed, 0)
    engine.espeak_SetParameter(3, {"neutral": 50, "high": 68, "low": 32}[voice], 0)
    pcm, phones = [], []

    @C.CFUNCTYPE(C.c_int, C.c_void_p, C.c_int, C.POINTER(Event))
    def collect(samples, length, events):
        if samples and length:
            pcm.append(C.string_at(samples, length * 2))
        for event in events:
            if not event.kind:
                break
            if event.kind == 7:
                phones.append(
                    (event.ms / 1000, event.name.decode("ascii", "ignore").lstrip("'"))
                )
        return 0

    engine.espeak_SetSynthCallback(collect)
    data = text.encode("utf-8")
    # Plain UTF-8 only. No SSML, phoneme commands or file input.
    if engine.espeak_Synth(data, C.c_size_t(len(data) + 1), 0, 1, 0, 1, None, None):
        raise RuntimeError("Speech synthesis failed")
    engine.espeak_Terminate()
    wave = np.frombuffer(b"".join(pcm), dtype="<i2")
    if not len(wave) or not phones:
        raise RuntimeError("Missing phonemes")
    samples = np.interp(
        np.arange(round(len(wave) * 48000 / rate)) * rate / 48000,
        np.arange(len(wave)),
        wave,
    )
    return (samples * 0.75).astype("<i2"), phones


def articulation(samples, phones, frames):
    if len(samples) > frames * 1600:
        return None
    start = min(8, (frames * 1600 - len(samples)) // 3200)
    track = np.zeros(frames * 1600, dtype="<i2")
    track[start * 1600 : start * 1600 + len(samples)] = samples
    energy = np.sqrt(np.mean(track.reshape(frames, 1600).astype(float) ** 2, axis=1))
    envelope = np.clip(energy / max(energy.max() * 0.32, 1), 0, 1)
    poses = np.zeros((frames, 2))
    for i in range(frames):
        t = (i - start + 0.5) / 30
        phone = next((p for when, p in reversed(phones) if when <= t), "")
        if not phone or phone.startswith(("_", "m", "b", "p")):
            continue
        rounded = phone.startswith(("o", "O", "u", "w", "U"))
        opening = 0.9 if phone[0] in "aAEOeV" else 0.58 if rounded else 0.32
        poses[i] = (opening, 0.85 if rounded else 0)
    poses *= envelope[:, None]
    smooth = np.pad(poses, ((1, 1), (0, 0)))
    return track, 0.2 * smooth[:-2] + 0.6 * smooth[1:-1] + 0.2 * smooth[2:]


def lip_frames(rgb, corners, poses):
    # A soft local inverse warp keeps the eyes, head and background stationary.
    left, right = corners
    center = (left + right) / 2
    span = np.linalg.norm(right - left)
    axis = (right - left) / span
    normal = np.array([-axis[1], axis[0]])
    h, w = rgb.shape[:2]
    x0, y0 = np.maximum(np.floor(center - span), 0).astype(int)
    x1, y1 = np.minimum(np.ceil(center + span), [w, h]).astype(int)
    patch = rgb[y0:y1, x0:x1]
    yy, xx = np.indices(patch.shape[:2], dtype=np.float32)
    dx, dy = (xx + x0 - center[0]) / span, (yy + y0 - center[1]) / span
    x, y = dx * axis[0] + dy * axis[1], dx * normal[0] + dy * normal[1]
    falloff = np.maximum(0, 1 - (x / 0.74) ** 2 - (y / 0.49) ** 2) ** 2
    for opened, rounded in poses:
        if opened < 0.002:
            yield rgb
            continue
        shift = span * falloff * (0.13 * opened * np.tanh(y * 19) + 0.055 * opened)
        pinch = span * falloff * x * 0.38 * rounded
        u = (xx - normal[0] * shift + axis[0] * pinch).astype(np.float32)
        v = (yy - normal[1] * shift + axis[1] * pinch).astype(np.float32)
        lips = cv2.remap(patch, u, v, cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)
        # Shade the inner opening, tapering to the mouth corners.
        interior = np.clip(
            (
                0.083 * opened * (1 - (x / (0.43 - 0.08 * rounded)) ** 2)
                - abs(y - 0.035 * opened)
            )
            * span,
            0,
            1,
        )
        out = rgb.copy()
        out[y0:y1, x0:x1] = lips * (1 - 0.68 * interior[:, :, None])
        yield out


def synthesize(text, frames, voice="neutral", speed=165):
    """Return normalized mono PCM and a per-frame array of lip poses."""
    if not 0 < len(text.strip()) <= 180 or not 100 <= speed <= 240:
        raise ValueError("Invalid speech settings")
    if not text.isprintable() or "<" in text or ">" in text:
        raise ValueError("Expected plain text")
    motion = articulation(*speak(text, speed, voice), frames)
    if motion is None:
        raise ValueError("Speech exceeds the requested duration")
    samples, poses = motion
    return samples.astype(float) / 32768, poses


def mouth_motion(image, poses):
    """Prepare a sequential frame function. Poses may also be authored by hand."""
    cv2.setNumThreads(1)
    rgb = np.array(image.convert("RGB"))
    corners = mouth(rgb)
    if corners is None:
        raise ValueError("Expected one clear front-facing subject")
    images = lip_frames(rgb, corners, poses)

    def draw(t):
        return Image.fromarray(next(images))

    return draw
