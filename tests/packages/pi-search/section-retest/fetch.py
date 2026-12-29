# Anonymous fixture preparation only; never redirect or save cookies.
from pathlib import Path
import http.client, urllib.parse, json, hashlib, sys, datetime
targets = {
    'rust':'https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html',
    'w3':'https://www.w3.org/TR/css-color-3/',
    'npm':'https://docs.npmjs.com/cli/v11/commands/npm-install/',
    'curl':'https://curl.se/docs/manpage.html',
    'stats':'https://docs.python.org/3.13/library/statistics.html',
    'java':'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Math.html',
    'ruby':'https://docs.ruby-lang.org/en/3.3/Array.html',
    'gnu':'https://www.gnu.org/software/coreutils/manual/html_node/sort-invocation.html',
    'cmake':'https://cmake.org/cmake/help/latest/command/file.html',
    'postgres':'https://www.postgresql.org/docs/17/sql-select.html',
    'temp':'https://docs.python.org/3.13/library/tempfile.html',
    'node':'https://nodejs.org/docs/latest-v22.x/api/path.html',
}
p=Path('.cache')
p.mkdir(exist_ok=True)
for key in sys.argv[1:]:
    url=targets[key]
    u=urllib.parse.urlsplit(url)
    try:
        c=http.client.HTTPSConnection(u.hostname,timeout=10)
        c.request('GET',u.path,headers={'User-Agent':'Mozilla/5.0','Accept':'text/html','Accept-Encoding':'identity'})
        r=c.getresponse()
        d=r.read(600000)
        cc=r.getheader('Cache-Control','')
        print(key,r.status,len(d),cc,r.getheader('Content-Type'),flush=True)
        if r.status!=200 or len(d)>500000 or 'html' not in r.getheader('Content-Type',''): continue
        d.decode('utf8')
        h=hashlib.sha256(d).hexdigest()
        if Path('SHA256SUMS').exists() and h+'  .cache/'+key+'.html' not in Path('SHA256SUMS').read_text(): continue
        with (p/(key+'.html')).open('xb') as f: f.write(d)
        (p/(key+'.json')).write_text(json.dumps([url,cc,h,datetime.datetime.now(datetime.timezone.utc).isoformat()]))
    except Exception as e: print(key,type(e).__name__)
