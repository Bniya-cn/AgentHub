"""Build the Windows x64 portable app with Python 3.10+ and a .NET 10 runtime."""
import hashlib
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.getenv('AGENTHUB_BUILD_CACHE', ROOT / '.build')).resolve()
OUTPUT = ROOT / 'dist'
NUGET = 'https://api.nuget.org/v3-flatcontainer/'
PACKAGES = {
    'webview': (NUGET+'microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg',
                '1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4'),
    'compilers': (NUGET+'microsoft.net.compilers.toolset/4.14.0/microsoft.net.compilers.toolset.4.14.0.nupkg',
                  '941a9cf3ea618d88d01a3dd6b1a45a06bcf07716a9f81ce4031caa3edd24a845'),
    'net48': (NUGET+'microsoft.netframework.referenceassemblies.net48/1.0.3/microsoft.netframework.referenceassemblies.net48.1.0.3.nupkg',
              '8a7e348538e7eb91351696911689f49e3d4f63f8bab517432bbe159b8b1104a2'),
    'node-win': ('https://nodejs.org/dist/v26.15.0/node-v26.15.0-win-x64.zip',
                 '879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53')
}

def package(key):
    url, digest = PACKAGES[key]
    path = CACHE / (key + '.zip')
    if not path.exists():
        print('Downloading', key, flush=True)
        with urlopen(url, timeout=180) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError('Download checksum mismatch: '+key)
        path.write_bytes(data)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError('Check cached file: '+str(path))
    return ZipFile(path)

def build(tmp):
    app = tmp / 'AgentHub'
    runtime = app / 'runtime'
    runtime.mkdir(parents=True)
    engine = app / 'engine'
    engine.mkdir()
    for name in ('agents','claude-relay','platform','persistence','process','access','sandbox','hub','server','refs','autonomous','workspace','ego','visual','plugins','setup','installer','provider'):
        shutil.copyfile(ROOT / (name+'.mjs'), engine / (name+'.mjs'))
    # Copy optional backend modules only when present in the repository.
    for opt in ('orchestration.mjs','framework.mjs','team.mjs','artifacts.mjs','questions.mjs'):
        if (ROOT / opt).is_file():
            shutil.copyfile(ROOT / opt, engine / opt)
    for extra in sorted(ROOT.glob('artifact-*.mjs')):
        if extra.is_file():
            shutil.copyfile(extra, engine / extra.name)
    (engine / 'public').mkdir()
    for name in ('index.html','app.js','welcome.js','diff.js','hub100.js','continuity.js','style.css','vct-embed.js','vct-embed.css'):
        shutil.copyfile(ROOT/'public'/name, engine/'public'/name)
    for name in ('LICENSE','README.md'):
        shutil.copyfile(ROOT/name, app/name)
    images = app / 'docs' / 'images'
    images.mkdir(parents=True)
    for name in (ROOT/'docs/images').glob('*.png'):
        shutil.copyfile(name,images/name.name)
    for name in ('AgentHub.exe.config','Check.cmd','check.mjs'):
        shutil.copyfile(ROOT/'windows'/name, app/name)
    with package('node-win') as z:
        for name in ['node.exe','LICENSE']:
            (runtime/name).write_bytes(z.read('node-v26.15.0-win-x64/'+name))
    with package('compilers') as z:
        for name in z.namelist():
            if name.startswith('tasks/netcore/bincore/'):
                z.extract(name,tmp)
    refs = []
    with package('net48') as z:
        for name in ('mscorlib','System','System.Core','System.Drawing','System.Windows.Forms','System.Net.Http'):
            refs.append(z.extract('build/.NETFramework/v4.8/'+name+'.dll',tmp))
    with package('webview') as z:
        for name in ('Core','WinForms'):
            file = 'Microsoft.Web.WebView2.'+name+'.dll'
            (app/file).write_bytes(z.read('lib/net462/'+file))
            refs.append(str(app/file))
        (app/'WebView2Loader.dll').write_bytes(z.read('runtimes/win-x64/native/WebView2Loader.dll'))
        (app/'WebView2-LICENSE.txt').write_bytes(z.read('LICENSE.txt'))
    png = (ROOT/'docs/images/icon.png').read_bytes()
    ico = tmp/'AgentHub.ico'
    ico.write_bytes(struct.pack('<HHHBBBBHHII',0,1,1,0,0,0,0,1,32,len(png),22)+png)
    subprocess.run([os.getenv('DOTNET','dotnet'),str(tmp/'tasks/netcore/bincore/csc.dll'),
        '/nologo','/noconfig','/nostdlib+','/deterministic+','/optimize+','/target:winexe','/platform:x64',
        '/win32icon:'+str(ico),'/out:'+str(app/'AgentHub.exe'),
        *['/reference:'+f for f in refs], str(ROOT/'windows/AgentHub.cs')], check=True, cwd=tmp)
    OUTPUT.mkdir(exist_ok=True)
    archive = OUTPUT/'AgentHub-Windows-x64.zip'
    with ZipFile(archive,'w',compression=ZIP_DEFLATED) as z:
        for path in sorted(app.rglob('*')):
            if path.is_file():
                z.write(path,path.relative_to(tmp))
    print(archive,hashlib.sha256(archive.read_bytes()).hexdigest())

if __name__=='__main__':
    CACHE.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory() as temp:
        build(Path(temp))
