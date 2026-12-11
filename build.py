import os,json,pathlib
p=pathlib.Path("public")
url=os.getenv("RENDER_EXTERNAL_URL","").rstrip("/")
if url:
    entries=json.loads((p/"photos.json").read_text())
    for e in entries:
        e["url"]=url+"/"+e["path"]
    (p/"photos.json").write_text(json.dumps(entries,ensure_ascii=False,indent=2))
    (p/"links.txt").write_text("\n".join(e["id"]+" "+e["title"]+" "+e["url"] for e in entries))
    (p/"sitemap.xml").write_text('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+''.join('<url><loc>'+s+'</loc></url>' for s in [url+'/',url+'/photos.json',url+'/links.txt']+[e['url'] for e in entries])+'</urlset>')
    (p/"robots.txt").write_text('User-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n\nUser-agent: *\nAllow: /\nSitemap: '+url+'/sitemap.xml\n')
