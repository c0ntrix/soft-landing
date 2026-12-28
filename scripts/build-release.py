"""Build platform, source and standalone skill ZIPs from an explicit file list.

Platform ZIPs bundle checksum-pinned Node. The standalone skill uses Node.js 22+.
"""
import argparse
from functools import lru_cache
import hashlib
from http.client import IncompleteRead
import io
import json
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent.parent
SOURCE_LIST = 'SOURCE-FILES.json'
NODE = 'v24.24.0'
PINS = {
    'windows-x64': ('win-x64/node.exe', '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'),
    'macos-arm64': (f'node-{NODE}-darwin-arm64.tar.gz', 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14'),
    'macos-x64': (f'node-{NODE}-darwin-x64.tar.gz', '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272'),
}

def digest(data):
    return hashlib.sha256(data).hexdigest()

def local_file(name):
    path = ROOT / name
    # Check every component, including the roots of copied directories.
    if path.resolve() != path or not path.is_file():
        raise SystemExit(f'Expected a regular source file without links: {name}')
    return path

@lru_cache(maxsize=1)
def source_files():
    if (ROOT / '.git').exists():
        names = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode('utf-8').split('\0')[:-1]
    elif (ROOT / SOURCE_LIST).is_file():
        try:
            names = json.loads(local_file(SOURCE_LIST).read_text(encoding='utf-8'))
        except ValueError:
            raise SystemExit(f'Invalid {SOURCE_LIST}. Extract the source ZIP again.')
    else:
        raise SystemExit(f'Build from a Git checkout or a complete Soft Landing source ZIP containing {SOURCE_LIST}.')
    if not isinstance(names, list) or not names or any(
            not isinstance(name, str) or any(c in name for c in ('\\', ':', '\0'))
            or any(part in ('', '.', '..') for part in name.split('/')) for name in names):
        raise SystemExit('Invalid source file list. Check the checkout or extract the source ZIP again.')
    private = {'.git', '.research', '.soft-landing', 'auth.json', 'HANDOFF.md',
               'artifacts', 'node_modules', '__pycache__', '.DS_Store', 'Thumbs.db'}
    return [name for name in names if not any(
        part in private or part.startswith('.env') or part.endswith(('.pyc', '.log'))
        for part in name.split('/'))]

def copy_source(name, target):
    # Enumerate listed files only, even when rebuilding from an extracted ZIP.
    files = [entry for entry in source_files() if entry == name or entry.startswith(name + '/')]
    if not files:
        raise SystemExit(f'Missing source entry: {name}. Check the checkout or extract the source ZIP again.')
    for entry in files:
        destination = target / Path(entry).relative_to(name)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(local_file(entry), destination)

VERSION = json.loads(local_file('package.json').read_text(encoding='utf-8'))['version']

def normalize_text(folder):
    # Packages built on Windows must contain runnable Unix scripts too.
    extensions = {'.md', '.js', '.mjs', '.cjs', '.json', '.yaml', '.yml', '.py', '.svg', '.sh', '.command', '.txt', '.sha256'}
    for path in folder.rglob('*'):
        if not path.is_file():
            continue
        if path.suffix in ('.cmd', '.ps1'):
            path.write_bytes(path.read_bytes().replace(b'\r\n', b'\n').replace(b'\n', b'\r\n'))
        elif path.suffix in extensions or path.name in ('soft-landing', 'LICENSE', '.gitignore', '.gitattributes'):
            path.write_bytes(path.read_bytes().replace(b'\r\n', b'\n'))

def download(path, expected):
    cache = ROOT / 'artifacts' / 'downloads' / path.replace('/', '_')
    cache.parent.mkdir(parents=True, exist_ok=True)
    if cache.exists():
        data = cache.read_bytes()
        if digest(data) == expected:
            return data
    for attempt in range(3):
        try:
            with urllib.request.urlopen(f'https://nodejs.org/dist/{NODE}/{path}', timeout=90) as response:
                data = response.read()
            break
        except (urllib.error.URLError, TimeoutError, ConnectionError, IncompleteRead) as error:
            code = getattr(error, 'code', None)
            if attempt == 2 or (code is not None and code not in (408, 429, 500, 502, 503, 504)):
                raise
            print(f'Node download interrupted. Retrying {path} (attempt {attempt + 2}/3).', flush=True)
            time.sleep(2 ** (attempt + 1))
    if digest(data) != expected:
        raise ValueError(f'Node checksum mismatch: {path}')
    with tempfile.TemporaryDirectory(dir=cache.parent) as tmp:
        verified = Path(tmp) / 'verified'
        verified.write_bytes(data)
        verified.replace(cache)
    return data

def add_runtime(target, platform):
    target.mkdir(parents=True)
    path, expected = PINS[platform]
    data = download(path, expected)
    if platform == 'windows-x64':
        binary, name = data, 'node.exe'
        # Extract the license from a checksum-verified release archive too.
        license_path, license_pin = PINS['macos-arm64']
        archive = download(license_path, license_pin)
    else:
        archive, name = data, 'node'
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
        license_member = next(m for m in tar.getmembers() if m.name.endswith('/LICENSE') and m.name.count('/') == 1)
        (target / 'LICENSE').write_bytes(tar.extractfile(license_member).read())
        if platform != 'windows-x64':
            node_member = next(m for m in tar.getmembers() if m.name.endswith('/bin/node') and m.isfile())
            binary = tar.extractfile(node_member).read()
    (target / name).write_bytes(binary)
    (target / name).chmod(0o755)
    (target / 'runtime.json').write_text(json.dumps({'version': NODE, 'sha256': digest(binary), 'source': f'https://nodejs.org/dist/{NODE}/{path}', 'archiveSha256': expected}, indent=2) + '\n')
    if platform != 'windows-x64':
        (target / 'arch.txt').write_text('arm64\n' if platform.endswith('arm64') else 'x86_64\n')

def write_zip(folder, destination):
    with zipfile.ZipFile(destination, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for path in sorted(folder.rglob('*'), key=Path.as_posix):
            if not path.is_file():
                continue
            rel = path.relative_to(folder.parent).as_posix()
            info = zipfile.ZipInfo(rel, date_time=(2026, 9, 10, 0, 0, 0))
            info.create_system = 3
            executable = path.name in ('node', 'soft-landing') or path.suffix in ('.sh', '.command')
            info.external_attr = (0o100755 if executable else 0o100644) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, path.read_bytes())
    # Keep one LF even on Windows so Unix checksum tools read the exact ZIP name.
    checksum = f'{digest(destination.read_bytes())}  {destination.name}\n'
    destination.with_suffix(destination.suffix + '.sha256').write_bytes(checksum.encode('ascii'))
    print(destination, flush=True)

def build(platform, out):
    name = f'soft-landing-{VERSION}-{platform}'
    with tempfile.TemporaryDirectory(prefix='landing-build-') as temp:
        stage = Path(temp) / name
        stage.mkdir()
        copy_source('packaging/soft-landing', stage / 'soft-landing')
        copy_source('skills/soft-landing', stage / 'soft-landing/skills/soft-landing')
        # OPEN must never dispatch to an older installer left in the folder.
        verifier = 'open.ps1' if platform == 'windows-x64' else 'open.sh'
        for file in (verifier, 'open.cjs', 'install.cjs'):
            copy_source('packaging/' + file, stage / 'soft-landing' / file)
        app = stage / 'soft-landing/skills/soft-landing/app'
        for file in ('soft-landing.example.json', 'LICENSE'):
            copy_source(file, app / file)
        add_runtime(app / 'runtime', platform)
        # Only the extracted app can use the current profile without an installation pin.
        (app / 'runtime/portable.txt').write_bytes(b'portable\n')
        if platform == 'windows-x64':
            for file in ('OPEN.cmd', 'INSTALL.cmd', 'install.ps1'):
                copy_source('packaging/' + file, stage / file)
            copy_source('packaging/Start-Soft-Landing.ps1', app / 'Start-Soft-Landing.ps1')
        else:
            for file in ('OPEN.command', 'INSTALL.command', 'install.sh'):
                copy_source('packaging/' + file, stage / file)
            copy_source('packaging/Start-Soft-Landing.command', app / 'Start-Soft-Landing.command')
            copy_source('packaging/soft-landing.sh', app / 'soft-landing')
        # Keep launch drafts and maintainer procedures in the source ZIP.
        for file in ('INSTALL.md', 'INSTALLATION.md', 'LICENSE', 'README.md', 'SECURITY.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
                     'docs/banner.svg', 'docs/AGENT-SETUP.md', 'docs/BENCHMARK.md',
                     'docs/CLI.md', 'docs/DEMO.md', 'docs/INTEGRATION.md', 'docs/PACKAGE-CHECK.md',
                     'docs/RELEASE-NOTES.md', 'docs/REVIEW-REQUESTS.md', 'docs/TEST-REPORT.md'):
            copy_source(file, stage / file)
        normalize_text(stage)
        # Machine-readable provenance for every shipped source and binary.
        manifest = {p.relative_to(stage).as_posix(): digest(p.read_bytes()) for p in stage.rglob('*') if p.is_file()}
        if platform != 'windows-x64':
            # macOS checks these files with shasum before starting Node.
            files = ('open.cjs', 'install.cjs', 'skills/soft-landing/app/runtime/node')
            pins = ''.join(f'{manifest["soft-landing/" + file]}  {file}\n' for file in files).encode('ascii')
            (stage / 'soft-landing/install.sha256').write_bytes(pins)
            manifest['soft-landing/install.sha256'] = digest(pins)
        (stage / 'CONTENTS.sha256.json').write_bytes((json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode())
        write_zip(stage, out / (name + '.zip'))

def source(out):
    with tempfile.TemporaryDirectory(prefix='landing-source-') as temp:
        stage = Path(temp) / f'soft-landing-{VERSION}-source'
        stage.mkdir()
        for manifest in ('.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json'):
            copy_source(manifest, stage / manifest)
        for name in ('src', 'skills', 'test', 'scripts', 'docs', 'packaging', '.github', 'AGENTS.md', 'README.md', 'INSTALL.md', 'INSTALLATION.md', 'LICENSE', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'package.json', 'soft-landing.ps1', 'soft-landing.example.json', 'task.example.md', '.gitignore', '.gitattributes'):
            copy_source(name, stage / name)
        names = sorted(p.relative_to(stage).as_posix() for p in stage.rglob('*') if p.is_file())
        (stage / SOURCE_LIST).write_bytes((json.dumps(names, indent=2) + '\n').encode())
        normalize_text(stage)
        skill = stage / 'skills/soft-landing'
        for name in ('SKILL.md', 'agents/openai.yaml', 'app/package.json', 'app/src/cli.js', 'references/managed.md'):
            if not (skill / name).is_file() or not (skill / name).stat().st_size:
                raise SystemExit(f'Missing or empty skill file: {name}')
        metadata, _, body = (skill / 'SKILL.md').read_text(encoding='utf-8').partition('\n---\n')
        if 'name: soft-landing' not in metadata.splitlines() or not body.strip():
            raise SystemExit('Missing or damaged skill instructions: SKILL.md')
        if (skill / 'app/runtime').exists():
            raise SystemExit('The standalone skill must not include app/runtime.')
        write_zip(stage, out / (stage.name + '.zip'))
        # Reuse the normalized, listed files. Add the license only to the standalone copy.
        shutil.copyfile(stage / 'LICENSE', skill / 'LICENSE')
        write_zip(skill, out / f'soft-landing-{VERSION}-skill.zip')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--platform', choices=[*PINS, 'all', 'source'], default='all')
    args = parser.parse_args()
    source_files()
    for manifest in ('packaging/soft-landing/.codex-plugin/plugin.json', 'skills/.codex-plugin/plugin.json',
                     'skills/.claude-plugin/plugin.json', 'skills/soft-landing/app/package.json'):
        if json.loads(local_file(manifest).read_text(encoding='utf-8'))['version'] != VERSION:
            parser.error(f'The version in {manifest} must match package.json before building a release.')
    out = ROOT / 'dist'
    out.mkdir(exist_ok=True)
    for platform in PINS if args.platform == 'all' else ([] if args.platform == 'source' else [args.platform]):
        build(platform, out)
    if args.platform in ('all', 'source'):
        source(out)
