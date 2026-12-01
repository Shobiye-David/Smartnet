"""Build trace files for TraceSource.

0) BEST for MAWI: stream straight from the website, stop after 5 minutes, never store the multi-GB file:
     curl -s https://mawi.wide.ad.jp/mawi/samplepoint-F/YYYY/YYYYMMDD1400.pcap.gz | \
       python -m simulator.trace_tools pcap --inp - --out data/traces/mawi_YYYYMMDD.csv --max-seconds 300
   (or point --inp at a downloaded .pcap / .pcap.gz file)

1) Convert a real trace (MAWI / CAIDA) into per-second Mbps:
     tshark -r mawi.pcap -T fields -e frame.time_epoch -e frame.len -E separator=, > packets.csv
     python -m simulator.trace_tools convert --inp packets.csv --out data/traces/mawi.csv --time-col 0 --bytes-col 1
2) Make the bundled sample (a self-similar STAND-IN, not real MAWI data):
     python -m simulator.trace_tools sample --out data/traces/sample_selfsimilar.csv"""
from __future__ import annotations
import argparse, gzip, io, os, struct, sys
import numpy as np
import pandas as pd


def convert(inp: str, out: str, time_col: int = 0, bytes_col: int = 1):
    df = pd.read_csv(inp, header=None, usecols=[time_col, bytes_col], names=["t", "bytes"], comment="#")
    df["sec"] = (df["t"] - df["t"].min()).astype(float).astype(int)
    mbps = df.groupby("sec")["bytes"].sum() * 8 / 1e6
    mbps = mbps.reindex(range(int(mbps.index.max()) + 1), fill_value=0.0)
    pd.DataFrame({"second": mbps.index, "mbps": mbps.values}).to_csv(out, index=False)
    return len(mbps)


def read_pcap(f):
    """Yield (unix_second, wire_length_bytes) for every packet in a classic .pcap stream.
    Uses the record header's ORIGINAL length, so MAWI/CAIDA header-only captures still give real packet sizes."""
    hdr = f.read(24)
    magics = {b"\xd4\xc3\xb2\xa1": "<", b"\xa1\xb2\xc3\xd4": ">",
              b"\x4d\x3c\xb2\xa1": "<", b"\xa1\xb2\x3c\x4d": ">"}
    if hdr[:4] == b"\n\r\r\n":
        raise ValueError("This is pcapng. Convert first:  editcap -F pcap in.pcapng out.pcap")
    if hdr[:4] not in magics:
        raise ValueError("Not a pcap file (or not gzip/pcap data)")
    rec = struct.Struct(magics[hdr[:4]] + "IIII")
    buf = b""
    while True:
        chunk = f.read(1 << 23)
        buf += chunk
        pos, n = 0, len(buf)
        while pos + 16 <= n:
            ts_s, _, caplen, origlen = rec.unpack_from(buf, pos)
            if pos + 16 + caplen > n:
                break
            yield ts_s, origlen
            pos += 16 + caplen
        buf = buf[pos:]
        if not chunk:
            return


def pcap_to_mbps(inp: str, out: str, max_seconds: int | None = None) -> int:
    """inp = file path or '-' for stdin; .gz is detected automatically."""
    raw = sys.stdin.buffer if inp == "-" else open(inp, "rb")
    f = io.BufferedReader(raw) if not hasattr(raw, "peek") else raw
    if f.peek(2)[:2] == b"\x1f\x8b":
        f = gzip.GzipFile(fileobj=f)
    bits: dict[int, int] = {}
    t0 = None
    for ts, length in read_pcap(f):
        if t0 is None:
            t0 = ts
        sec = ts - t0
        if sec < 0:
            continue
        if max_seconds is not None and sec >= max_seconds:
            break
        bits[sec] = bits.get(sec, 0) + length * 8
    if not bits:
        raise ValueError("No packets read")
    n = max(bits) + 1
    mbps = [bits.get(i, 0) / 1e6 for i in range(n)]
    pd.DataFrame({"second": range(n), "mbps": mbps}).to_csv(out, index=False)
    return n


def sample(out: str, seconds: int = 900, sources: int = 40, seed: int = 7):
    """Many ON/OFF sources with heavy-tailed (Pareto) periods -> bursty, self-similar traffic,
    the same statistical shape reported for real internet traces."""
    rng = np.random.default_rng(seed)
    total = np.zeros(seconds)
    for _ in range(sources):
        t, on = 0.0, rng.random() < 0.5
        rate = rng.uniform(1, 10)
        while t < seconds:
            dur = (rng.pareto(1.4) + 1) * 3
            if on:
                total[int(t):int(min(t + dur, seconds))] += rate
            t, on = t + dur, not on
    pd.DataFrame({"second": range(seconds), "mbps": total + 2}).to_csv(out, index=False)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("convert"); c.add_argument("--inp", required=True); c.add_argument("--out", required=True)
    c.add_argument("--time-col", type=int, default=0); c.add_argument("--bytes-col", type=int, default=1)
    k = sub.add_parser("pcap"); k.add_argument("--inp", required=True); k.add_argument("--out", required=True)
    k.add_argument("--max-seconds", type=int, default=None)
    s = sub.add_parser("sample"); s.add_argument("--out", default="data/traces/sample_selfsimilar.csv")
    a = ap.parse_args()
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    if a.cmd == "pcap":
        n = pcap_to_mbps(a.inp, a.out, a.max_seconds)
        print(n, "seconds ->", a.out)
    elif a.cmd == "convert":
        print(convert(a.inp, a.out, a.time_col, a.bytes_col), "seconds ->", a.out)
    else:
        sample(a.out); print("sample trace ->", a.out)
