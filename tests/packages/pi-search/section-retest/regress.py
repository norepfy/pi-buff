"""Apply each archived delivery diff only to a disposable copy; no network/real settings."""
import subprocess,shutil,tempfile,os
from pathlib import Path
here=Path.cwd()
source=here.parents[3]/'packages'
tests='anchors semantic multi symbols embedded citations evidence read-limit content-encoding extractions cache'.split()
with tempfile.TemporaryDirectory(dir=here,prefix='.isolated-') as d:
    base=Path(d)
    (base/'node_modules').symlink_to(source/'node_modules',target_is_directory=True)
    temp=base/'tmp'
    temp.mkdir()
    dest=base/'tests/packages/pi-search/test'
    dest.mkdir(parents=True)
    for name in tests:
        shutil.copyfile(here.parent/'test'/(name+'.test.mjs'), dest/(name+'.test.mjs'))
    env={'PI_OFFLINE':'1','PI_CODING_AGENT_DIR':str(temp),'HOME':str(temp),'PATH':os.environ['PATH'],'TMPDIR':str(temp),'LANG':'C.UTF-8'}
    prod=base/'packages/pi-search'
    results=[]
    for arm in 'ABC':
        print('Arm',arm,flush=True)
        shutil.copytree(source/'pi-search/src',prod/'src')
        shutil.copyfile(source/'pi-search/index.ts',prod/'index.ts')
        if arm!='A':
            subprocess.run(['patch','-p1','--fuzz=0','--batch','--input',str(here/(arm+'.patch'))],cwd=prod,env=env,check=True)
        for name in tests:
            p=subprocess.run(['node','--permission','--allow-fs-read='+d,'--allow-fs-read='+str(source/'node_modules'),'--allow-fs-write='+str(temp),
                str(dest/(name+'.test.mjs'))],cwd=base,env=env)
            results.append(p.returncode)
        shutil.rmtree(prod)
    if any(results): raise SystemExit(1)
