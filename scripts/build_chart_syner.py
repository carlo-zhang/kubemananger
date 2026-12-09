#!/usr/bin/env python3
"""Package the Helm chart and per-architecture offline image bundles."""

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


def build_bundle(
    *,
    arch: str,
    version: str,
    chart: Path,
    chart_name: str,
    images: tuple[tuple[str, str], ...],
    output_parent: Path,
    docker_bin: str,
    helm_bin: str,
) -> Path:
    platform = f"linux/{arch}"
    bundle_name = f"chart-syner-v{version}-{arch}"
    output = output_parent / bundle_name
    bundle_archive = output_parent / f"{bundle_name}.tar.gz"

    staging = Path(tempfile.mkdtemp(prefix=f".{bundle_name}.staging-", dir=output_parent))
    temporary_archive = output_parent / f"{bundle_name}.tar.gz.partial"
    completed = False
    try:
        charts_dir = staging / "charts"
        charts_dir.mkdir()
        run(helm_bin, "package", str(chart), "--destination", str(charts_dir))
        packaged_chart = charts_dir / f"{chart_name}-{version}.tgz"
        if not packaged_chart.is_file():
            raise RuntimeError(f"helm did not produce {packaged_chart.name}")

        image_dir = staging / "images"
        image_dir.mkdir()
        records = []
        for name, reference in images:
            raw = image_dir / f"{name}.tar"
            zipped = image_dir / f"{name}.tar.gz"
            run(docker_bin, "pull", "--platform", platform, reference)
            run(docker_bin, "image", "save", "--platform", platform, "--output", str(raw), reference)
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
            "version": version,
            "architecture": arch,
            "platform": platform,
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
        stable_stage = output_parent / bundle_name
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
    return bundle_archive


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", default="0.0.3", help="chart and package version without v")
    parser.add_argument("--chart-dir", default="charts/kubemanager")
    parser.add_argument("--output-dir", default="dist", help="parent directory for the bundles")
    parser.add_argument("--app-image", help="default: ghcr.io/carlo-zhang/kubemananger:<version>")
    parser.add_argument("--postgres-image", default="postgres:16-alpine")
    parser.add_argument("--mysql-image", default="mysql:8.4")
    parser.add_argument(
        "--architecture",
        choices=(*ARCHITECTURES, "all"),
        default="all",
        help="build one architecture or both (default: all)",
    )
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

    output_parent = Path(args.output_dir)
    output_parent = output_parent if output_parent.is_absolute() else ROOT / output_parent
    output_parent = output_parent.resolve()

    architectures = ARCHITECTURES if args.architecture == "all" else (args.architecture,)
    expected = [
        output_parent / f"chart-syner-v{args.version}-{arch}{suffix}"
        for arch in architectures
        for suffix in ("", ".tar.gz")
    ]
    conflicts = [path for path in expected if path.exists()]
    if conflicts:
        parser.error("output already exists: " + ", ".join(str(path) for path in conflicts))
    output_parent.mkdir(parents=True, exist_ok=True)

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

    for arch in architectures:
        build_bundle(
            arch=arch,
            version=args.version,
            chart=chart,
            chart_name=chart_name,
            images=images,
            output_parent=output_parent,
            docker_bin=args.docker_bin,
            helm_bin=args.helm_bin,
        )

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, subprocess.CalledProcessError, RuntimeError, ValueError) as error:
        print(f"chart-syner: {error}", file=sys.stderr)
        raise SystemExit(1) from error
