import gzip, io, struct
import pandas as pd
from simulator.trace_tools import pcap_to_mbps


def make_pcap(packets, big_endian=False):
    e = ">" if big_endian else "<"
    out = struct.pack(e + "IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 96, 1)
    for ts, wire in packets:       # captured only 96 bytes, wire length is larger (like MAWI)
        out += struct.pack(e + "IIII", ts, 0, min(96, wire), wire) + b"\x00" * min(96, wire)
    return out


def test_pcap_to_mbps_gz_and_limits(tmp_path):
    pk = [(1000, 1500)] * 1000 + [(1001, 500)] * 2000 + [(1003, 1000)] * 10   # second 2 is empty
    p = tmp_path / "t.pcap.gz"
    p.write_bytes(gzip.compress(make_pcap(pk)))
    out = tmp_path / "t.csv"
    assert pcap_to_mbps(str(p), str(out)) == 4
    df = pd.read_csv(out)
    assert df.mbps.round(3).tolist() == [12.0, 8.0, 0.0, 0.08]
    assert pcap_to_mbps(str(p), str(out), max_seconds=2) == 2


def test_big_endian_and_rejects_pcapng(tmp_path):
    p = tmp_path / "b.pcap"; p.write_bytes(make_pcap([(5, 1000)] * 10, big_endian=True))
    assert pcap_to_mbps(str(p), str(tmp_path / "b.csv")) == 1
    q = tmp_path / "x.pcapng"; q.write_bytes(b"\n\r\r\n" + b"\x00" * 40)
    try:
        pcap_to_mbps(str(q), str(tmp_path / "x.csv")); assert False
    except ValueError as e:
        assert "pcapng" in str(e)
