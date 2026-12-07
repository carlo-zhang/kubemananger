#!/usr/bin/env python3
"""Package a Helm chart and both CPU architectures of its runtime images."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ARCHITECTURES = ("amd64", "arm64")


def run(*command: str) -> None:
    print("+", " ".join(command), flush=True)
    subprocess.run(command, check=True)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def compress(source: Path, destination: Path) -> None:
    with source.open("rb") as raw, destination.open("wb") as target:
        with gzip.GzipFile(fileobj=target, mode="wb", filename="", mtime=0) as zipped:
            shutil.copyfileobj(raw, zipped, 1024 * 1024)


def archive_directory(directory: Path, output: Path) -> None:
    # Stable paths and headers make the outer archive independent of the build clock.
    with output.open("wb") as target:
        with gzip.GzipFile(fileobj=target, mode="wb", filename="", mtime=0) as zipped:
            with tarfile.open(fileobj=zipped, mode="w") as archive:
                for path in (directory, *sorted(directory.rglob("*"))):
                    name = directory.name
                    if path != directory:
                        name += "/" + path.relative_to(directory).as_posix()
                    info = tarfile.TarInfo(name + ("/" if path.is_dir() else ""))
                    info.uid = info.gid = info.mtime = 0
                    info.uname = info.gname = ""
                    if path.is_dir():
                        info.type = tarfile.DIRTYPE
                        info.mode = 0o755
                        archive.addfile(info)
                    elif path.is_file():
                        info.mode = 0o644
                        info.size = path.stat().st_size
                        with path.open("rb") as source:
                            archive.addfile(info, source)
                    else:
                        raise ValueError(f"unsupported bundle entry: {path}")


def chart_field(chart: Path, field: str) -> str:
    for line in chart.read_text(encoding="utf-8").splitlines():
        match = re.match(rf"^{re.escape(field)}:\s*['\"]?([^'\"#\s]+)", line)
        if match:
            return match.group(1)
    raise ValueError(f"Chart.yaml has no {field}: {chart}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", default="0.0.1", help="chart and package version without v")
    parser.add_argument("--chart-dir", default="charts/kubemanager")
    parser.add_argument("--output-dir", help="default: dist/chart-syner-v<version>")
    parser.add_argument("--app-image", help="default: ghcr.io/carlo-zhang/kubemananger:<version>")
    parser.add_argument("--postgres-image", default="postgres:16-alpine")
    parser.add_argument("--mysql-image", default="mysql:8.4")
    parser.add_argument("--docker-bin", default="docker", help=argparse.SUPPRESS)
    parser.add_argument("--helm-bin", default="helm", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?", args.version):
        parser.error("--version must be a semantic version without a leading v")
    chart = Path(args.chart_dir)
    chart = chart if chart.is_absolute() else ROOT / chart
    chart = chart.resolve()
    if not (chart / "Chart.yaml").is_file():
        parser.error(f"chart not found: {chart}")
    if chart_field(chart / "Chart.yaml", "version") != args.version:
        parser.error("--version must match the chart's Chart.yaml version")
    chart_name = chart_field(chart / "Chart.yaml", "name")

    output = Path(args.output_dir or f"dist/chart-syner-v{args.version}")
    output = output if output.is_absolute() else ROOT / output
    output = output.resolve()
    bundle_archive = Path(str(output) + ".tar.gz")
    if output.exists() or bundle_archive.exists():
        parser.error(f"output already exists: {output} or {bundle_archive}")
    output.parent.mkdir(parents=True, exist_ok=True)

    for command in (args.docker_bin, args.helm_bin):
        if shutil.which(command) is None:
            parser.error(f"required command not found: {command}")
    save_help = subprocess.run(
        [args.docker_bin, "image", "save", "--help"], check=True, capture_output=True, text=True
    ).stdout
    if "--platform" not in save_help:
        parser.error("Docker image save --platform is required (Docker API 1.48 or newer)")

    images = (
        ("kubemanager", args.app_image or f"ghcr.io/carlo-zhang/kubemananger:{args.version}"),
        ("postgres", args.postgres_image),
        ("mysql", args.mysql_image),
    )
    staging = Path(tempfile.mkdtemp(prefix=f".{output.name}.staging-", dir=output.parent))
    temporary_archive = Path(str(bundle_archive) + ".partial")
    completed = False
    try:
        charts_dir = staging / "charts"
        charts_dir.mkdir()
        run(args.helm_bin, "package", str(chart), "--destination", str(charts_dir))
        packaged_chart = charts_dir / f"{chart_name}-{args.version}.tgz"
        if not packaged_chart.is_file():
            raise RuntimeError(f"helm did not produce {packaged_chart.name}")

        records = []
        for arch in ARCHITECTURES:
            platform = f"linux/{arch}"
            image_dir = staging / "images" / platform.replace("/", "-")
            image_dir.mkdir(parents=True)
            for name, reference in images:
                raw = image_dir / f"{name}.tar"
                zipped = image_dir / f"{name}.tar.gz"
                run(args.docker_bin, "pull", "--platform", platform, reference)
                run(args.docker_bin, "image", "save", "--platform", platform, "--output", str(raw), reference)
                try:
                    compress(raw, zipped)
                finally:
                    raw.unlink(missing_ok=True)
                records.append(
                    {
                        "name": name,
                        "reference": reference,
                        "platform": platform,
                        "archive": zipped.relative_to(staging).as_posix(),
                        "sha256": sha256(zipped),
                    }
                )

        shutil.copyfile(ROOT / "docs" / "chart-syner.md", staging / "README.md")
        manifest = {
            "name": "chart-syner",
            "version": args.version,
            "chart": packaged_chart.relative_to(staging).as_posix(),
            "chart_sha256": sha256(packaged_chart),
            "images": records,
        }
        (staging / "MANIFEST.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        entries = sorted(path for path in staging.rglob("*") if path.is_file())
        (staging / "SHA256SUMS").write_text(
            "".join(f"{sha256(path)}  {path.relative_to(staging).as_posix()}\n" for path in entries),
            encoding="utf-8",
        )

        # The stable external name is independent of the temporary staging path.
        stable_stage = output.parent / output.name
        staging.rename(stable_stage)
        staging = stable_stage
        archive_directory(staging, temporary_archive)
        temporary_archive.replace(bundle_archive)
        completed = True
    except Exception:
        temporary_archive.unlink(missing_ok=True)
        raise
    finally:
        if staging.exists() and not completed:
            shutil.rmtree(staging)

    print(f"Created {bundle_archive}")
    print(f"SHA256 {sha256(bundle_archive)}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, subprocess.CalledProcessError, RuntimeError, ValueError) as error:
        print(f"chart-syner: {error}", file=sys.stderr)
        raise SystemExit(1) from error
