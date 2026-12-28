"""Inspect the signature markers of a PRN captured through the Windows FILE: port."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path


MARKERS = (
    ("@EJL", b"@EJL"),
    ("ESC@", b"\x1b@"),
    ("REMOTE1", b"REMOTE1"),
)


def inspect(path: Path) -> int:
    if not path.is_file():
        print(f"Fichier introuvable : {path}", file=sys.stderr)
        return 2

    data = path.read_bytes()
    print(f"Fichier : {path}")
    print(f"Taille : {len(data):,} octets".replace(",", " "))
    print(f"En-tête (64 octets max) : {data[:64].hex(' ')}")

    missing = []
    for label, marker in MARKERS:
        offset = data.find(marker)
        if offset < 0:
            missing.append(label)
            print(f"{label}: ABSENT")
        else:
            print(f"{label}: présent à l’offset {offset}")

    if missing:
        print("Échec : marqueur(s) absent(s) : " + ", ".join(missing), file=sys.stderr)
        return 1

    print("Signature de référence EJL / ESC/P / REMOTE1 détectée.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Vérifie taille et marqueurs d’un .prn produit par le pilote Windows."
    )
    parser.add_argument("prn_file", type=Path, help="chemin du fichier .prn à inspecter")
    args = parser.parse_args()
    return inspect(args.prn_file)


if __name__ == "__main__":
    raise SystemExit(main())
