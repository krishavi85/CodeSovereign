"""CodeSovereign Hosted GPU runner. This file is uploaded to Kaggle with one base64 payload filled in.

It installs a pinned, checksum-verified Ollama, serves it on the notebook's own loopback only (no tunnel, no inbound access),
runs the prompts and writes one results.json. Prompts and answers are never printed. Importing this file does nothing."""
import base64
import hashlib
import json
import os
import shutil
import subprocess
import time
import urllib.request

PAYLOAD_B64 = "__PAYLOAD_B64__"

OLLAMA_VERSION = "0.40.18"
OLLAMA_URL = "https://github.com/ollama/ollama/releases/download/v0.40.18/ollama-linux-amd64.tar.zst"
OLLAMA_SHA256 = "b82649006cb5b54ed1237fa2d1a26a7f939a4fd03150033759acbff7ff315adf"
BASE = "http://127.0.0.1:11434"
OUT = "/kaggle/working/results.json"
MAX_ANSWER_CHARS = 20000


def log(message):
    print(message, flush=True)


def decode_payload(text):
    raw = base64.b64decode(text, validate=True)
    payload = json.loads(raw.decode("utf-8"))
    payload["_inputSha256"] = hashlib.sha256(raw).hexdigest()
    return payload


def gpu_report():
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total,memory.used", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=30)
        return [line.strip()[:120] for line in out.stdout.splitlines() if line.strip()][:8] if out.returncode == 0 else []
    except Exception:
        return []


def check_gpus(gpus):
    if not gpus:
        raise RuntimeError("no GPU was allocated to this notebook")


def new_results(payload):
    return {"schema": 1, "jobId": payload["jobId"], "inputSha256": payload["_inputSha256"], "status": "failed", "error": "",
            "model": payload["model"], "digest": "", "ollamaVersion": "", "gpus": [], "timings": {}, "answers": []}


def call(path, body=None, timeout=600):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(BASE + path, data=data, headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def run_prompts(payload, call, save, clock, results=None):
    results = results if results is not None else new_results(payload)
    deadline = payload.get("_startedAt", clock()) + payload["budgetSeconds"]
    model = payload["model"]

    def chat(content, options):
        body = {"model": model, "messages": [{"role": "user", "content": content}], "stream": False, "keep_alive": "10m", "options": options}
        if payload.get("think") is not None:
            body["think"] = payload["think"]
        return call("/api/chat", body, timeout=max(30, deadline - clock()))

    try:
        results["ollamaVersion"] = str(call("/api/version").get("version", ""))[:40]
        digest = next((str(m.get("digest", "")) for m in call("/api/tags").get("models", []) if m.get("name") == model), "")
        results["digest"] = digest[:12]
        if digest[:12] != payload["digest"]:
            raise RuntimeError("the downloaded model does not have the expected digest")
        started = clock()
        chat("Reply with the word OK.", dict(payload["options"], num_predict=8))      # warm-up, not part of the results
        results["timings"]["load"] = round(clock() - started, 1)
        for index, prompt in enumerate(payload["prompts"]):
            if clock() >= deadline:
                results["status"], results["error"] = "partial", "the time budget ran out"
                return results
            reply = chat(prompt, payload["options"])
            tokens = int(reply.get("eval_count", 0) or 0)
            results["answers"].append({
                "index": index, "text": str(reply.get("message", {}).get("content", ""))[:MAX_ANSWER_CHARS], "outputTokens": tokens,
                "seconds": round(float(reply.get("total_duration", 0) or 0) / 1e9, 2), "cutOff": tokens >= payload["options"]["num_predict"]})
            save(results)
            log("answered %d of %d" % (index + 1, len(payload["prompts"])))
        results["status"] = "ok"
    except Exception as error:
        results["status"] = "partial" if results["answers"] else "failed"
        results["error"] = ("%s: %s" % (type(error).__name__, error))[:300]
    finally:
        save(results)
    return results


def write_results(results):
    with open(OUT + ".tmp", "w", encoding="utf-8") as handle:
        json.dump(results, handle)
    os.replace(OUT + ".tmp", OUT)


def setup(payload, timings):
    """Install the pinned Ollama, start it on loopback, download the model. Returns the server process."""
    if payload["ollamaVersion"] != OLLAMA_VERSION:
        raise RuntimeError("this runner only installs Ollama " + OLLAMA_VERSION)
    started = time.time()
    if not shutil.which("zstd"):
        subprocess.run(["apt-get", "update", "-qq"], check=True, timeout=600)
        subprocess.run(["apt-get", "install", "-y", "-qq", "zstd"], check=True, timeout=600)
    archive, target = "/tmp/ollama.tar.zst", "/tmp/ollama"
    urllib.request.urlretrieve(OLLAMA_URL, archive)
    digest = hashlib.sha256()
    with open(archive, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    if digest.hexdigest() != OLLAMA_SHA256:
        raise RuntimeError("the Ollama download does not match its published checksum")
    os.makedirs(target, exist_ok=True)
    subprocess.run(["tar", "--zstd", "-xf", archive, "-C", target], check=True, timeout=900)
    os.remove(archive)
    timings["install"] = round(time.time() - started, 1)

    binary = target + "/bin/ollama"
    env = dict(os.environ, **{"OLLAMA_HOST": "127.0.0.1:11434", "OLLAMA_MODELS": "/tmp/ollama-models"})
    server = subprocess.Popen([binary, "serve"], env=env, stdout=open("/tmp/ollama.log", "w"), stderr=subprocess.STDOUT)
    started = time.time()
    for _ in range(90):
        try:
            call("/api/version", timeout=5)
            break
        except Exception:
            time.sleep(1)
    else:
        raise RuntimeError("the model server did not start")
    timings["server"] = round(time.time() - started, 1)

    started = time.time()
    with open("/tmp/pull.log", "w") as handle:
        subprocess.run([binary, "pull", payload["model"]], env=env, check=True, timeout=1800, stdout=handle, stderr=subprocess.STDOUT)
    timings["download"] = round(time.time() - started, 1)
    return server


def main():
    began = time.time()
    payload = decode_payload(PAYLOAD_B64)
    payload["_startedAt"] = began
    results = new_results(payload)
    server = None
    try:
        results["gpus"] = gpu_report()
        check_gpus(results["gpus"])
        log("GPU: " + "; ".join(results["gpus"]))
        server = setup(payload, results["timings"])
        run_prompts(payload, call, write_results, time.time, results)
        results["gpus"] = gpu_report() or results["gpus"]
    except Exception as error:
        results["status"] = "partial" if results["answers"] else "failed"
        results["error"] = ("%s: %s" % (type(error).__name__, error))[:300]
    finally:
        if server:
            server.terminate()
        write_results(results)
        log("finished: " + results["status"])


if __name__ == "__main__":
    main()
