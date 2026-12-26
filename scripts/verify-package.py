"""Install and exercise a built release on its native platform, without an account."""
import argparse
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
VERSION = json.loads((ROOT / 'package.json').read_text())['version']

def run(args, expected=0, **kwargs):
    result = subprocess.run([str(a) for a in args], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=60, **kwargs)
    if result.returncode != expected:
        raise AssertionError(f'{args}: exit {result.returncode}\n{result.stdout}\n{result.stderr}')
    return result.stdout

def verify(target, codex_check=False):
    if not __debug__:
        raise SystemExit('Run package verification without Python optimization so all checks execute.')
    native = {('Windows', 'amd64'): 'windows-x64', ('Darwin', 'arm64'): 'macos-arm64',
              ('Darwin', 'x86_64'): 'macos-x64'}.get((platform.system(), platform.machine().lower()))
    if not native:
        raise SystemExit('Run this check on a supported Windows x64 or macOS machine.')
    assert target == native, f'Run {target} package on its native OS/architecture, not {native}'
    archive = ROOT / 'dist' / f'soft-landing-{VERSION}-{target}.zip'
    expected = archive.with_suffix('.zip.sha256').read_text().split()[0]
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == expected
    with tempfile.TemporaryDirectory(prefix='soft landing package ') as tmp:
        base = Path(tmp)
        with zipfile.ZipFile(archive) as zipped:
            for member in zipped.infolist():
                relative = Path(member.filename)
                assert not relative.anchor and '..' not in relative.parts and relative.parts[0] == archive.stem
                zipped.extract(member, base)
                path = base / member.filename
                if os.name != 'nt': path.chmod((member.external_attr >> 16) & 0o777)
                assert not any(part in relative.parts for part in ('.research', 'artifacts', '.soft-landing', 'auth.json', '.git', '.env', '.DS_Store', 'node_modules'))
        package = base / archive.stem
        manifest = json.loads((package / 'CONTENTS.sha256.json').read_text())
        actual = {p.relative_to(package).as_posix() for p in package.rglob('*') if p.is_file()}
        assert actual == set(manifest) | {'CONTENTS.sha256.json'}
        for name, digest in manifest.items():
            assert hashlib.sha256((package / name).read_bytes()).hexdigest() == digest, name
        plugin = package / 'soft-landing/.codex-plugin/plugin.json'
        assert json.loads(plugin.read_text(encoding='utf-8'))['version'] == VERSION
        skill_root, desktop = base / "User's [Codex] $ home" / 'skills', base / 'desktop'
        installed = skill_root / 'soft-landing'
        # Exercise CODEX_HOME and the real setup path without ever discovering a runner account.
        env = {k: v for k, v in os.environ.items() if not k.startswith(('CODEX_', 'OPENAI_', 'SOFT_LANDING_', 'NODE_', 'TEST_'))}
        env.update(HOME=str(base), USERPROFILE=str(base), CODEX_HOME=str(skill_root.parent), CODEX_BIN=str(base / 'missing-codex.exe'))
        offline = partial(run, env=env)
        payload = package / 'soft-landing/skills/soft-landing'
        launcher = desktop / ('Soft Landing.lnk' if os.name == 'nt' else 'Soft Landing.command')
        if os.name == 'nt':
            powershell = ['powershell.exe', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass']
            command = [*powershell, '-File', package / 'install.ps1', '-ShortcutDirectory', desktop]
        else:
            command = [package / 'INSTALL.command']
            env['SOFT_LANDING_SHORTCUT_DIR'] = str(desktop)
            # Some extractors drop execute permissions. The installer must restore them.
            for name in ('runtime/node', 'soft-landing', 'Start-Soft-Landing.command'):
                file = payload / 'app' / name
                assert os.access(file, os.X_OK)
                file.chmod(0o644)

        # A partial or damaged extraction must leave no active skill, shortcut or staging files.
        menu = payload / 'app/src/menu.js'
        original = menu.read_bytes()
        menu.write_bytes(b'truncated')
        offline(command, expected=1)
        assert not installed.exists() and not launcher.exists() and not list(skill_root.glob('.soft-landing-install-*'))
        menu.write_bytes(original)
        (payload / 'local-file.txt').write_text('must stay in the download')
        output = offline(command)
        assert f'Installed Soft Landing {VERSION}' in output and 'Check setup' in output
        assert 'View a paused example (offline)' in output
        assert (installed / 'SKILL.md').exists()
        assert not (installed / 'local-file.txt').exists()
        app = installed / 'app'
        node = app / 'runtime' / ('node.exe' if os.name == 'nt' else 'node')
        cli = app / 'src/cli.js'
        assert json.loads((app / 'package.json').read_text())['version'] == VERSION
        assert VERSION in offline([node, cli, '--help']).splitlines()[0].split()
        assert offline([node, '--version']).strip() == json.loads((app / 'runtime/runtime.json').read_text())['version']
        project = base / 'project with spaces'
        project.mkdir()
        assert 'No Soft Landing tasks' in offline([node, cli, 'status', '--cwd', project])
        assert 'SOFT LANDING' in offline([node, app / 'src/menu.js'], input='0\n')
        assert launcher.exists()
        if os.name == 'nt':
            # Read the saved shortcut and exercise its exact menu command with redirected input.
            start = app / 'Start-Soft-Landing.ps1'
            check = """[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
            $link = (New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK)
            [Console]::WriteLine($link.TargetPath)
            [Console]::WriteLine($link.Arguments)"""
            shell_path, args = offline([*powershell, '-Command', check], env=dict(env, TEST_LINK=str(launcher))).splitlines()
            # Compare the actual files. The temporary directory can use an 8.3 alias.
            system_shell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
            assert Path(shell_path).samefile(system_shell), shell_path
            prefix = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "'
            assert args.startswith(prefix) and args.endswith('"'), args
            menu_path = Path(args[len(prefix):-1])
            assert menu_path.samefile(start), (menu_path, start)
            assert 'SOFT LANDING' in offline([shell_path, *powershell[1:], '-File', menu_path], input='0\n')
        else:
            assert 'SOFT LANDING' in offline([launcher], input='0\n')
            assert 'Usage:' in offline([app / 'soft-landing', '--help'])
        # Drive the installed menu by prompt, including option 6 with child processes blocked.
        offline([node, ROOT / 'test/menu.test.js', '--installed-app', app])
        # An update must not silently overwrite the user's existing installation.
        marker = installed / 'keep-my-file.txt'
        marker.write_text('preserve me')
        offline(command, expected=1)
        assert marker.read_text() == 'preserve me'
        # The documented manual update preserves the backup and unrelated desktop files.
        backup = base / 'previous installation'
        installed.rename(backup)
        launcher.unlink()
        launcher.write_text('user shortcut')
        update_env = dict(env, CODEX_HOME=str(base / 'unused'))
        if os.name == 'nt':
            output = offline([*command, '-SkillRoot', skill_root, '-NoCheck'], env=update_env)
        else:
            update_env.update(SOFT_LANDING_SKILL_ROOT=str(skill_root), SOFT_LANDING_NO_CHECK='1')
            output = offline(['/bin/bash', package / 'install.sh'], env=update_env)
        assert 'Checking Codex setup' not in output and not (base / 'unused').exists()
        assert 'Desktop launcher unavailable' in output and 'double-clicking' not in output
        assert launcher.read_text() == 'user shortcut'
        assert (backup / marker.name).read_text() == 'preserve me' and not marker.exists()
        # Report a missing prerequisite as JSON; do not accidentally use runner auth.
        result = json.loads(offline([node, cli, 'doctor', '--json'], expected=2))
        assert result['ok'] is False and result['canStart'] is False
        # Exercise the installed controller via a real stdio process with fake quota.
        offline([node, ROOT / 'scripts/package-smoke.js', app, project])
        if codex_check:
            setup = json.loads(run([node, cli, 'doctor', '--json']))
            assert setup['ok'], setup
            run([node, ROOT / 'scripts/verify-skill-discovery.js', app, skill_root.parent, project])
            print('PASS real Codex: setup/account read and installed skill discovery, no model calls')
        print(f'PASS {target}: manifest, damage rejection, install, bundled runtime, launcher, menu, status, safe manual update, doctor, simulated start/resume')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--platform', required=True, choices=['windows-x64', 'macos-arm64', 'macos-x64'])
    parser.add_argument('--codex-check', action='store_true', help='Also verify a locally signed-in Codex and skill discovery; no model calls')
    args = parser.parse_args()
    verify(args.platform, args.codex_check)
