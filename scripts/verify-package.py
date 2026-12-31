"""Install and exercise a built release on its native platform, without an account."""
import argparse
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import runpy
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote, urlsplit
import zipfile

ROOT = Path(__file__).resolve().parent.parent
VERSION = json.loads((ROOT / 'package.json').read_text())['version']

def run(args, expected=0, stderr=subprocess.PIPE, *, timeout=60, **kwargs):
    result = subprocess.run([str(a) for a in args], stdout=subprocess.PIPE, stderr=stderr,
                            text=True, encoding='utf-8', errors='replace', timeout=timeout, **kwargs)
    if result.returncode != expected:
        raise AssertionError(f'{args}: exit {result.returncode}\n{result.stdout}\n{result.stderr}')
    return result.stdout

def move_used_installation(installed, backup):
    # Windows can briefly keep a handle to the bundled executable after
    # the last test exits. Retry only the move, never the installer.
    deadline = time.monotonic() + 3
    while True:
        try:
            return installed.rename(backup)
        except PermissionError as error:
            if getattr(error, 'winerror', None) not in (5, 32, 33) or time.monotonic() >= deadline:
                raise
            time.sleep(0.1)

def verify_checksum(archive):
    # This runs on Windows too. macOS shasum reads a CR as part of the filename.
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    assert archive.with_suffix('.zip.sha256').read_bytes() == f'{digest}  {archive.name}\n'.encode('ascii')

def verify_doc_paths(folder):
    # A link that works on GitHub can be missing in a smaller desktop ZIP.
    for doc in folder.rglob('*.md'):
        text = re.sub(r'^```.*?^```', '', doc.read_text(encoding='utf-8'), flags=re.M | re.S)
        for link in re.findall(r'(?:\]\(|(?:href|src)=")([^\s)"]+)', text):
            url = urlsplit(link)
            if url.scheme or url.netloc or not url.path:
                continue
            target = (doc.parent / unquote(url.path)).resolve()
            assert target.is_relative_to(folder.resolve()) and target.exists(), (doc, link)

def verify_source_rebuild(base, node, env):
    # Keep both archives out of dist on platform-only jobs.
    offline = partial(run, env=env)
    runpy.run_path(str(ROOT / 'scripts/build-release.py'))['source'](base)
    source = base / f'soft-landing-{VERSION}-source.zip'
    skill = base / f'soft-landing-{VERSION}-skill.zip'
    with zipfile.ZipFile(source) as zipped:
        zipped.extractall(base)
    tree = base / source.stem
    verify_doc_paths(tree)
    expected = {p.relative_to(tree / 'skills').as_posix(): p
                for p in (tree / 'skills/soft-landing').rglob('*') if p.is_file()}
    expected['soft-landing/LICENSE'] = tree / 'LICENSE'
    with zipfile.ZipFile(skill) as zipped:
        assert sorted(zipped.namelist()) == sorted(expected)
        for name, path in expected.items():
            assert zipped.read(name) == path.read_bytes(), name
        zipped.extractall(base)

    verify_doc_paths(base / 'soft-landing')
    # Use only the bundled executable, with the standalone CLI outside a plain project.
    project = base / 'plain project with spaces'
    project.mkdir()
    cli = [node, base / 'soft-landing/app/src/cli.js']
    draft = project / 'draft.md'
    draft.write_text('First')
    receipt = project / 'receipt.json'
    notes = {'goal': 'Draft a note', 'files': [draft.name, receipt.name], 'nextStep': 'Review it'}
    saved = json.loads(offline([*cli, 'save', '--json'], cwd=project, input=json.dumps(notes)))
    assert (saved['fingerprintedCount'], saved['absentCount'], saved['uncheckedCount']) == (1, 1, 0)
    text_file = project / '.soft-landing' / 'runs' / saved['id'] / 'notes.txt'
    text = text_file.read_text(encoding='utf-8')
    assert all(s in text for s in (saved['id'], notes['goal'], notes['nextStep'], 'Absent', receipt.name))
    assert 'First' not in text and 'sha256' not in text
    draft.write_text('Revised')
    receipt.write_text('{"status":"queued"}')
    assert text_file.read_text(encoding='utf-8') == text
    listing = json.loads(offline([*cli, 'review', '--list'], cwd=project))
    [preview] = listing['checkpoints']
    assert preview == dict(id=saved['id'], at=saved['at'], goal=notes['goal'], kind='portable')
    review = json.loads(offline([*cli, 'review', '--run', preview['id']], cwd=project))
    assert review['id'] == saved['id'] and review['checkpoint']['goal'] == notes['goal']
    assert review['files'] == [{'file': draft.name, 'status': 'changed'}, {'file': receipt.name, 'status': 'created'}]
    picked = offline([*cli, 'status', '--pick'], cwd=project, input='1\n')
    assert all(text in picked for text in (saved['id'], notes['nextStep'], 'Changed', draft.name, 'Created', receipt.name))
    assert draft.read_text() == 'Revised' and json.loads(receipt.read_text()) == {'status': 'queued'}

    if os.name == 'nt':
        # Exercise the skill's PowerShell recipe with the shipped runtime.
        # Getting a valid receipt alone does not prove that the path survived.
        draft = project / 'Résumé 東京.md'
        draft.write_text('Second')
        notes = {'goal': 'Check the résumé', 'files': [draft.name], 'nextStep': 'Read it'}
        text = project / 'fixture.json'
        text.write_text(json.dumps(notes, ensure_ascii=False), encoding='utf-8')
        command = r"""$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        Get-Content -LiteralPath 'fixture.json' -Raw -Encoding UTF8 | & $env:TEST_NODE $env:TEST_CLI save --json
        exit $LASTEXITCODE"""
        start = time.monotonic()
        result = offline(['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
                         cwd=project, env=dict(env, TEST_NODE=str(node), TEST_CLI=str(cli[1])))
        print(f'PowerShell package save in {time.monotonic() - start:.2f}s')
        review = json.loads(offline([*cli, 'review', '--run', json.loads(result)['id']], cwd=project))
        assert review['checkpoint']['goal'] == notes['goal']
        assert review['files'] == [{'file': draft.name, 'status': 'unchanged'}]

    for name in ('docs/private-notes.md', 'skills/soft-landing/app/src/local.js', 'packaging/soft-landing/notes.txt'):
        (tree / name).write_text('local only')
    for name in ('packaging/OPEN.cmd', 'packaging/INSTALL.cmd', 'packaging/open.ps1', 'packaging/install.ps1'):
        script = tree / name
        script.write_bytes(script.read_bytes().replace(b'\r\n', b'\n'))
    command = [sys.executable, tree / 'scripts/build-release.py', '--platform', 'source']
    run(command, cwd=tree)
    for archive in (source, skill):
        rebuilt = tree / 'dist' / archive.name
        assert rebuilt.read_bytes() == archive.read_bytes()
        verify_checksum(archive)
        verify_checksum(rebuilt)
    def rejected(reason):
        result = subprocess.run(command, cwd=tree, capture_output=True, text=True, timeout=60)
        assert result.returncode == 1 and reason in result.stderr, result.stderr
    instructions = tree / 'skills/soft-landing/SKILL.md'
    instructions.write_bytes(b'truncated')
    rejected('SKILL.md')
    if os.name != 'nt':
        instructions.unlink()
        instructions.symlink_to(tree / 'docs/private-notes.md')
        rejected('without links')
    (tree / 'SOURCE-FILES.json').unlink()
    rejected('Git checkout')

def verify(target, codex_check=False):
    if not __debug__:
        raise SystemExit('Run package verification without Python optimization so all checks execute.')
    native = {('Windows', 'amd64'): 'windows-x64', ('Darwin', 'arm64'): 'macos-arm64',
              ('Darwin', 'x86_64'): 'macos-x64'}.get((platform.system(), platform.machine().lower()))
    if not native:
        raise SystemExit('Run this check on a supported Windows x64 or macOS machine.')
    assert target == native, f'Run {target} package on its native OS/architecture, not {native}'
    archive = ROOT / 'dist' / f'soft-landing-{VERSION}-{target}.zip'
    verify_checksum(archive)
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
        manifest_file = package / 'CONTENTS.sha256.json'
        manifest = json.loads(manifest_file.read_text())
        actual = {p.relative_to(package).as_posix() for p in package.rglob('*') if p.is_file()}
        assert actual == set(manifest) | {'CONTENTS.sha256.json'}
        verify_doc_paths(package)
        assert {'INSTALLATION.md', 'docs/CLI.md', 'docs/banner.svg', 'docs/PACKAGE-CHECK.md',
                'docs/AGENT-SETUP.md', 'docs/BENCHMARK.md', 'docs/DEMO.md'} <= actual
        assert not actual.intersection({'docs/LAUNCH.md', 'docs/RELEASE-PLAN.md'})
        for name, digest in manifest.items():
            assert hashlib.sha256((package / name).read_bytes()).hexdigest() == digest, name
        plugin = package / 'soft-landing/.codex-plugin/plugin.json'
        assert json.loads(plugin.read_text(encoding='utf-8'))['version'] == VERSION
        skill_root, desktop = base / "User's [Codex] $ home 中文" / 'skills', base / 'desktop'
        installed = skill_root / 'soft-landing'
        # Exercise CODEX_HOME and the real setup path without ever discovering a runner account.
        env = {k: v for k, v in os.environ.items() if not k.startswith(('CODEX_', 'OPENAI_', 'SOFT_LANDING_', 'NODE_', 'TEST_'))}
        env.update(HOME=str(base), USERPROFILE=str(base), CODEX_HOME=str(skill_root.parent), CODEX_BIN=str(base / 'missing-codex.exe'))
        offline = partial(run, env=env)
        payload = package / 'soft-landing/skills/soft-landing'
        launcher = desktop / ('Soft Landing.lnk' if os.name == 'nt' else 'Soft Landing.command')
        if os.name == 'nt':
            powershell = ['powershell.exe', '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass']
            open_menu = ['cmd.exe', '/d', '/c', package / 'OPEN.cmd']
            command = [*powershell, '-File', package / 'install.ps1', '-ShortcutDirectory', desktop]
        else:
            open_menu = [package / 'OPEN.command']
            command = [package / 'INSTALL.command']
            env['SOFT_LANDING_SHORTCUT_DIR'] = str(desktop)
            # Some extractors drop execute permissions. The installer must restore them.
            for name in ('runtime/node', 'soft-landing', 'Start-Soft-Landing.command'):
                file = payload / 'app' / name
                assert os.access(file, os.X_OK)
                file.chmod(0o644)

        def portable_example():
            output = offline(open_menu, input='6\n', cwd=base)
            assert 'SOFT LANDING' in output and VERSION in output, output
            assert 'Demo 5h quota left: warn 15%, pause 5%' in output.splitlines(), output
            assert 'Claude Code' in output and 'OpenCode' in output
            assert 'Installed Soft Landing' not in output and 'Installation finished' not in output
            assert not skill_root.parent.exists() and not desktop.exists() and not (base / '.codex').exists()
            assert (payload / 'app/runtime/portable.txt').read_bytes() == b'portable\n'
            assert not (payload / 'app/runtime/codex-home.txt').exists()

        # OPEN runs in place even with no profile. The offline example needs no credentials.
        portable_example()

        # Earlier installers always installed, ignoring OPEN's mode. Simulate a
        # mixed extraction, including a stale helper with matching checksums.
        # Neither installer may run. Both stand-ins exit early if called.
        wrapper = package / ('install.ps1' if os.name == 'nt' else 'install.sh')
        installer = package / 'soft-landing/install.cjs'
        records = [manifest_file]
        if os.name != 'nt': records.append(package / 'soft-landing/install.sha256')
        backups = {path: path.read_bytes() for path in [wrapper, installer, *records]}
        try:
            wrapper.write_bytes(b'exit 91\n')
            installer.write_bytes(b'process.exit(92);\n')
            for record in records:
                data = backups[record]
                for file in (wrapper, installer):
                    old = hashlib.sha256(backups[file]).hexdigest().encode('ascii')
                    new = hashlib.sha256(file.read_bytes()).hexdigest().encode('ascii')
                    data = data.replace(old, new)
                record.write_bytes(data)
            portable_example()
        finally:
            for path, data in backups.items(): path.write_bytes(data)

        # A discoverable simulated Codex must not be started by the installer.
        observed = base / 'observed-home.txt'
        fixture = (ROOT / 'test/fixtures/task-server.js').as_uri()
        (base / 'app-server').write_text(
            "import('node:fs').then(fs => {\n"
            "  fs.writeFileSync('observed-home.txt', process.env.CODEX_HOME || 'unset');\n"
            f"  return import({json.dumps(fixture)});\n"
            "});\n", encoding='utf-8')
        runtime = 'node.exe' if os.name == 'nt' else 'node'
        verify_source_rebuild(base, payload / 'app/runtime' / runtime, env)
        simulated = dict(env, CODEX_BIN=str(payload / 'app/runtime' / runtime))
        # A deliberate setup check uses the inherited profile and never saves it into the ZIP.
        output = offline(open_menu, input='1\n', env=simulated, cwd=base)
        assert 'Ready for a separate Codex task.' in output and 'Chat hooks and the Codex sandbox were not tested.' in output, output
        assert observed.read_text(encoding='utf-8') == env['CODEX_HOME'], output
        assert not (payload / 'app/runtime/codex-home.txt').exists() and not skill_root.exists()
        observed.unlink()

        project = base / 'project with spaces'
        project.mkdir()

        def check_mcp_and_mixed_profile(app, extra_marker, contents):
            node = app / 'runtime' / runtime
            cli = app / 'src/cli.js'
            request = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list', 'params': {'_meta': {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientCapabilities': {}}}}
            response = offline([node, cli, 'mcp', '--cwd', project], input=json.dumps(request) + '\n')
            tools = json.loads(response)['result']['tools']
            assert {tool['name'] for tool in tools} == {'save_checkpoint', 'review_checkpoint', 'list_checkpoints'}

            # Both markers are valid on their own and name no conflicting home.
            # Their coexistence must stop setup before the app-server starts.
            marker = app / 'runtime' / extra_marker
            marker.write_bytes(contents)
            try:
                result = offline([node, cli, 'doctor', '--json'], expected=2, cwd=base,
                                 env=dict(env, CODEX_BIN=str(node)))
                assert 'profile path is missing or damaged' in json.loads(result)['error'], result
                assert not observed.exists(), 'Mixed profile reached the app-server'
            finally:
                marker.unlink()

        check_mcp_and_mixed_profile(payload / 'app', 'codex-home.txt', env['CODEX_HOME'].encode('utf-8'))

        def reject_damage():
            for entry in (open_menu, command):
                output = offline(entry, expected=1, input='', stderr=subprocess.STDOUT)
                assert 'missing or damaged' in output.lower(), output
                assert 'SOFT LANDING' not in output and 'Installed Soft Landing' not in output, output
                assert 'Installation finished' not in output, output
                assert not os.path.lexists(launcher) and not list(skill_root.glob('.soft-landing-install-*'))

        # A partial or damaged extraction must leave no active skill, shortcut or staging files.
        menu = payload / 'app/src/menu.js'
        original = menu.read_bytes()
        menu.write_bytes(b'truncated')
        reject_damage()
        menu.write_bytes(original)
        # The menu imports the controller. Claude invokes its hook separately.
        # Reject omissions even if the package's own manifest also lacks the file.
        original = manifest_file.read_bytes()
        for module in ('controller.js', 'demo.js', 'task-picker.js', 'claude.js', 'claude-hooks.js'):
            dependency = payload / 'app/src' / module
            saved = dependency.rename(base / module)
            incomplete = manifest.copy()
            del incomplete[dependency.relative_to(package).as_posix()]
            manifest_file.write_text(json.dumps(incomplete))
            reject_damage()
            assert not installed.exists()
            manifest_file.write_bytes(original)
            saved.rename(dependency)
        (payload / 'local-file.txt').write_text('must stay in the download')

        # A launcher must stay with its original installation when an alias moves.
        # Directory junctions avoid elevated symlink permissions on Windows.
        alias = base / 'profile alias'
        skill_root.parent.mkdir(exist_ok=True)
        alias_target = skill_root.parent
        if os.name != 'nt':
            # POSIX resolves links before "..". A lexical join would publish in
            # base/skills even though both the shell and profile use skill_root.
            alias_target = skill_root.parent / 'child'
            alias_target.mkdir()
            unrelated = base / 'skills' / 'another-skill'
            unrelated.mkdir(parents=True)
            # A missing directory before ".." has no physical parent to use.
            refused = dict(env, CODEX_HOME=str(base / 'absent' / '..' / 'profile'),
                           SOFT_LANDING_SKILL_ROOT=str(base / 'unpublished'))
            output = offline(command, env=refused, input='', expected=1, stderr=subprocess.STDOUT)
            assert 'Cannot resolve CODEX_HOME' in output, output
            assert not any((base / name).exists() for name in ('absent', 'profile', 'unpublished'))
            assert not os.path.lexists(launcher)
        offline([simulated['CODEX_BIN'], '-e',
                 "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
                 alias_target, alias])
        install_home = alias if os.name == 'nt' else alias / '..'
        output = offline(command, env=dict(simulated, CODEX_HOME=str(install_home)), cwd=base)
        alias = alias.rename(base / 'renamed profile alias')
        if os.name != 'nt':
            assert list(unrelated.parent.iterdir()) == [unrelated] and unrelated.is_dir()
            alias = alias / '..'
        assert not observed.exists() and 'Checking Codex setup' not in output
        assert f'Installed Soft Landing {VERSION}' in output and 'Check Codex connection' in output
        assert 'View a paused example (offline)' in output
        invitation = 'Use Soft Landing. Save my place at each milestone.'
        assert invitation in output and '$soft-landing save my place.' in output
        assert output.index(invitation) < output.index('$soft-landing save my place.')
        assert 'Automatic quota checks' in output
        assert (installed / 'SKILL.md').exists()
        assert not (installed / 'local-file.txt').exists()
        app = installed / 'app'
        node = app / 'runtime' / runtime
        assert not (app / 'runtime/portable.txt').exists()
        profile = app / 'runtime/codex-home.txt'
        assert Path(profile.read_text(encoding='utf-8')).samefile(skill_root.parent)
        cli = app / 'src/cli.js'
        assert json.loads((app / 'package.json').read_text())['version'] == VERSION
        help_text = offline([node, cli, '--help'])
        assert VERSION in help_text.splitlines()[0].split()
        assert 'Replace --help with a command' in help_text
        assert '  status --run ID --files' in help_text.splitlines()
        assert 'status --pick' in help_text and 'review --list' in help_text
        assert offline([node, '--version']).strip() == json.loads((app / 'runtime/runtime.json').read_text())['version']
        demo = offline([node, cli, 'demo'], cwd=project)
        assert 'Simulated pause' in demo and 'Created     receipt.json' in demo and 'Review queued' in demo
        assert 'No Soft Landing tasks' in offline([node, cli, 'status', '--cwd', project])
        check_mcp_and_mixed_profile(app, 'portable.txt', b'portable\n')
        assert 'SOFT LANDING' in offline([node, app / 'src/menu.js'], input='0\n')
        assert launcher.exists(), output
        if os.name == 'nt':
            # Read the saved shortcut and exercise its exact menu command with redirected input.
            cli_command = [*powershell, '-Command', r"""$app = Join-Path $env:CODEX_HOME 'skills\soft-landing\app'
            & "$app\runtime\node.exe" "$app\src\cli.js" --version
            & "$app\runtime\node.exe" "$app\src\cli.js" status --json"""]
            start = app / 'Start-Soft-Landing.ps1'
            check = """[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
            $shell = New-Object -ComObject Shell.Application
            $folder = $shell.NameSpace([IO.Path]::GetDirectoryName($env:TEST_LINK))
            $link = $folder.ParseName([IO.Path]::GetFileName($env:TEST_LINK)).GetLink
            [Console]::WriteLine($link.Path)
            [Console]::WriteLine($link.Arguments)
            [Console]::WriteLine($link.WorkingDirectory)"""
            shell_path, args, working_dir = offline([*powershell, '-Command', check], env=dict(env, TEST_LINK=str(launcher))).splitlines()
            # Compare the actual files. The temporary directory can use an 8.3 alias.
            system_shell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
            assert Path(shell_path).samefile(system_shell), shell_path
            assert Path(working_dir).samefile(app), working_dir
            prefix = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "'
            assert args.startswith(prefix) and args.endswith('"'), args
            menu_path = Path(args[len(prefix):-1])
            assert menu_path.samefile(start), (menu_path, start)
            shortcut = [shell_path, *powershell[1:], '-File', menu_path]
        else:
            shortcut = [launcher]
            assert 'Usage:' in offline([app / 'soft-landing', '--help'])
            cli_command = ['/bin/zsh', '-ef', '-c', '''app="$CODEX_HOME/skills/soft-landing/app"
            "$app/soft-landing" --version
            "$app/soft-landing" status --json''']
        # Follow the installed commands in docs/CLI.md from an empty project.
        assert offline(cli_command, cwd=project).splitlines() == [VERSION, '[]']
        assert not (project / '.soft-landing').exists()
        # A desktop launch need not inherit the original terminal's CODEX_HOME.
        # Answer each prompt as it arrives, using the shortcut's real command.
        drive = r"""
        const [file, ...args] = process.argv.slice(1);
        const child = require('node:child_process').spawn(file, args, { timeout: 15000 });
        let pending = '', first = true;
        child.stdout.on('data', chunk => {
          process.stdout.write(chunk);
          pending += chunk;
          if (!pending.includes('Choose: ')) return;
          pending = '';
          child.stdin.write(first ? '1\n' : '0\n');
          first = false;
        });
        child.stderr.pipe(process.stderr);
        child.on('close', code => { process.exitCode = code ?? 1; });
        """
        desktop_env = dict(simulated, CODEX_BIN=str(node))
        del desktop_env['CODEX_HOME']
        output = offline([node, '-e', drive, *shortcut], env=desktop_env, cwd=base)
        assert 'SOFT LANDING' in output and 'Ready for a separate Codex task.' in output, output
        assert Path(observed.read_text(encoding='utf-8')).samefile(skill_root.parent)
        observed.unlink()
        conflict = dict(desktop_env, CODEX_HOME=str(base / 'different profile'))
        output = offline([node, '-e', drive, *shortcut], env=conflict, cwd=base)
        assert 'CODEX_HOME' in output and not observed.exists(), output
        result = offline([node, cli, 'doctor', '--json'], cwd=base, env=dict(desktop_env, CODEX_HOME=str(alias)))
        assert json.loads(result)['ok'] and Path(observed.read_text(encoding='utf-8')).samefile(skill_root.parent)
        observed.unlink()
        # A wrapper could override the pinned path after it starts. Reject
        # another reported profile before sending any account request.
        requests = base / 'profile-requests.log'
        other = dict(desktop_env, TEST_SERVER_HOME=str(base / 'different profile'), TEST_QUOTA_LOG=str(requests))
        result = offline([node, cli, 'doctor', '--json'], expected=2, env=other, cwd=base)
        assert 'CODEX_HOME' in json.loads(result)['error']
        assert requests.read_text().splitlines() == ['initialize']
        observed.unlink()
        # A damaged local path must not silently select the default account.
        saved = profile.rename(base / 'saved-home.txt')
        assert 'No Soft Landing tasks' in offline([node, cli, 'status', '--cwd', project])
        result = offline([node, cli, 'doctor', '--json'], expected=2, env=desktop_env, cwd=base)
        assert 'CODEX_HOME' in json.loads(result)['error'] and not observed.exists()
        saved.rename(profile)
        # This suite launches the installed menu repeatedly. Each menu still
        # has a 10-second limit in driveMenu, even on a slow Intel Mac.
        offline([node, ROOT / 'test/menu.test.js', '--installed-app', app], timeout=5 * 60)
        # Report a missing prerequisite as JSON; do not accidentally use runner auth.
        result = json.loads(offline([node, cli, 'doctor', '--json'], expected=2))
        assert result['ok'] is False and result['canStart'] is False
        # Exercise the installed controller via a real stdio process with fake quota.
        offline([node, ROOT / 'scripts/package-smoke.js', app, project])
        if codex_check:
            # Only this optional installation references the real profile. Keep
            # both its files and shortcut under the disposable test directory.
            optional = base / 'real-cli' / 'skills'
            home = os.environ.get('CODEX_HOME') or str(Path.home() / '.codex')
            real_env = dict(env, CODEX_HOME=home, SOFT_LANDING_SKILL_ROOT=str(optional))
            optional_command = [*command, '-SkillRoot', optional] if os.name == 'nt' else command
            offline(optional_command, env=real_env)
            real_app = optional / 'soft-landing/app'
            setup = json.loads(run([real_app / 'runtime' / runtime, real_app / 'src/cli.js', 'doctor', '--json']))
            assert setup['ok'], setup
            run([node, ROOT / 'scripts/verify-skill-discovery.js', app, skill_root.parent, project])
            print('PASS real Codex: setup/account read and installed skill discovery, no model calls')
        # An update must not silently overwrite the user's existing installation.
        marker = installed / 'keep-my-file.txt'
        marker.write_text('preserve me')
        offline(command, expected=1)
        assert marker.read_text() == 'preserve me'
        # A helper truncated to a comment is still valid JavaScript. An old
        # installation must not make a no-op installer appear to succeed.
        launcher.unlink()
        for file in (installer, package / 'soft-landing/open.cjs', payload / 'app/runtime' / runtime):
            saved = file.rename(base / file.name)
            file.write_bytes(b'// truncated')
            reject_damage()
            file.unlink()
            if os.name != 'nt':
                file.symlink_to(saved)
                reject_damage()
                file.unlink()
            saved.rename(file)
        if os.name != 'nt':
            pins = package / 'soft-landing/install.sha256'
            original = pins.read_bytes()
            pins.write_bytes(original.splitlines(keepends=True)[0])
            reject_damage()
            pins.write_bytes(original)
        assert marker.read_text() == 'preserve me'
        # The documented manual update preserves the backup and unrelated desktop files.
        backup = base / 'previous installation'
        move_used_installation(installed, backup)
        launcher.write_text('user shortcut')
        update_env = dict(env, CODEX_HOME=str(base / 'unused'))
        if os.name == 'nt':
            output = offline([*command, '-SkillRoot', skill_root, '-NoCheck'], env=update_env)
        else:
            update_env.update(CODEX_HOME=str(alias / 'unused'), SOFT_LANDING_SKILL_ROOT=str(skill_root),
                              SOFT_LANDING_NO_CHECK='1', LC_ALL='en_US.UTF-8')
            output = offline(['/bin/bash', package / 'install.sh'], env=update_env)
            unused = skill_root.parent.resolve() / 'unused'
            assert Path(profile.read_text(encoding='utf-8')) == unused and not unused.exists()
            # Exercise the exact copy/paste command in the default Mac shell.
            fallback = next(line for line in output.splitlines() if line.strip().startswith('/bin/bash '))
            assert 'SOFT LANDING' in offline(['/bin/zsh', '-f', '-c', fallback], env=update_env, input='0\n')
        assert 'Checking Codex setup' not in output and not (base / 'unused').exists()
        assert 'Desktop launcher unavailable' in output and 'double-clicking' not in output
        assert launcher.read_text() == 'user shortcut'
        assert (backup / marker.name).read_text() == 'preserve me' and not marker.exists()
        print(f'PASS {target}: manifest, damage rejection, portable menu, offline install, MCP tools, mixed profile rejection, bundled runtime, launcher profile isolation, menu, status, safe manual update, doctor, simulated start/resume')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--platform', required=True, choices=['windows-x64', 'macos-arm64', 'macos-x64'])
    parser.add_argument('--codex-check', action='store_true', help='Also verify a locally signed-in Codex and skill discovery; no model calls')
    args = parser.parse_args()
    verify(args.platform, args.codex_check)
