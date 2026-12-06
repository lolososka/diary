#!/usr/bin/env python3
"""Build and verify a signed APK with Android SDK and JDK tools."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parent
WEB = ROOT.parent / "docs"
BUILD_TOOLS = "36.0.0"
HOST_SUFFIX = ".exe" if os.name == "nt" else ""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", default=os.environ.get("ANDROID_HOME"))
    parser.add_argument("--jdk", default=os.environ.get("JAVA_HOME"))
    parser.add_argument("--keystore", required=True, type=Path)
    parser.add_argument("--alias", default="diary")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if not args.sdk or not args.jdk:
        parser.error("Provide --sdk and --jdk, or set ANDROID_HOME and JAVA_HOME.")
    if not os.environ.get("DIARY_KEYSTORE_PASSWORD"):
        parser.error("Set DIARY_KEYSTORE_PASSWORD for apksigner.")
    if not args.keystore.is_file():
        parser.error("Keystore file is missing.")

    sdk = Path(args.sdk).resolve()
    jdk = Path(args.jdk).resolve() / "bin"
    tools = sdk / "build-tools" / BUILD_TOOLS
    jar = sdk / "platforms" / "android-34" / "android.jar"
    java = jdk / ("java" + HOST_SUFFIX)
    javac = jdk / ("javac" + HOST_SUFFIX)
    aapt2 = tools / ("aapt2" + HOST_SUFFIX)
    zipalign = tools / ("zipalign" + HOST_SUFFIX)
    d8 = tools / "lib" / "d8.jar"
    signer = tools / "lib" / "apksigner.jar"
    for path in (jar, java, javac, aapt2, zipalign, d8, signer):
        if not path.is_file():
            parser.error(f"Missing build dependency: {path}")

    def run(*command):
        subprocess.run(command, check=True)

    with tempfile.TemporaryDirectory(prefix="diary-android-") as directory:
        temp = Path(directory)
        classes = temp / "classes"
        dex = temp / "dex"
        generated = temp / "generated"
        resources = temp / "res" / "mipmap-xxxhdpi"
        assets = temp / "assets"
        for folder in (classes, dex, generated, resources, assets):
            folder.mkdir(parents=True)
        for source in (WEB / "index.html", WEB / "app.js", WEB / "sync.js", WEB / "grades.js", WEB / "grade-report.js", WEB / "schedule.js", WEB / "college-groups.js",
                       WEB / "style.css", WEB / "manifest.webmanifest"):
            shutil.copyfile(source, assets / source.name)
        shutil.copytree(WEB / "assets", assets / "assets")
        shutil.copytree(ROOT / "res", resources.parent, dirs_exist_ok=True)
        shutil.copyfile(WEB / "assets" / "diary-192.png", resources / "diary.png")
        compiled = temp / "resources.zip"
        unsigned = temp / "unsigned.apk"
        aligned = temp / "aligned.apk"
        signed = temp / "signed.apk"
        run(aapt2, "compile", "--dir", resources.parent, "-o", compiled)
        run(aapt2, "link", "-I", jar, "--manifest", ROOT / "AndroidManifest.xml",
            "-A", assets, "--java", generated, "-o", unsigned, compiled)
        run(javac, "--release", "8", "-Xlint:-options", "-encoding", "UTF-8",
            "-classpath", jar, "-d", classes, *sorted((ROOT / "src").rglob("*.java")),
            *sorted(generated.rglob("*.java")))
        run(java, "-cp", d8, "com.android.tools.r8.D8", "--release", "--min-api", "26",
            "--lib", jar, "--output", dex, *sorted(classes.rglob("*.class")))
        with zipfile.ZipFile(unsigned, "a", compression=zipfile.ZIP_DEFLATED) as apk:
            apk.write(dex / "classes.dex", "classes.dex")
        run(zipalign, "-f", "4", unsigned, aligned)
        run(java, "-jar", signer, "sign", "--ks", args.keystore.resolve(),
            "--ks-key-alias", args.alias, "--ks-pass", "env:DIARY_KEYSTORE_PASSWORD",
            "--v4-signing-enabled", "false", "--out", signed, aligned)
        run(zipalign, "-c", "4", signed)
        run(java, "-jar", signer, "verify", "--verbose", "--print-certs", signed)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(signed, args.output)


if __name__ == "__main__":
    main()
