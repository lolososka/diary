#!/usr/bin/env python3
"""Run the desktop checks for the notification logic (NotifyDiff) with a JDK and org.json."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
SUFFIX = ".exe" if os.name == "nt" else ""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jdk", default=os.environ.get("JAVA_HOME"))
    parser.add_argument("--json-jar", required=True, type=Path, help="org.json jar, e.g. json-20231013.jar")
    args = parser.parse_args()
    if not args.jdk:
        parser.error("Provide --jdk or set JAVA_HOME.")
    jdk = Path(args.jdk) / "bin"
    sources = [ROOT / "src/io/github/lolososka/diary/NotifyDiff.java", ROOT / "tests/NotifyDiffTest.java"]
    with tempfile.TemporaryDirectory(prefix="diary-notify-") as classes:
        subprocess.run([jdk / ("javac" + SUFFIX), "--release", "8", "-Xlint:-options", "-encoding", "UTF-8",
                        "-classpath", args.json_jar, "-d", classes, *sources], check=True)
        subprocess.run([jdk / ("java" + SUFFIX), "-cp", os.pathsep.join([classes, str(args.json_jar)]),
                        "io.github.lolososka.diary.NotifyDiffTest"], check=True)


if __name__ == "__main__":
    main()
