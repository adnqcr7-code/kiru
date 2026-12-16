import asyncio, threading, http.server, functools
from playwright.async_api import async_playwright
handler=functools.partial(http.server.SimpleHTTPRequestHandler,directory='/home/hatch/workspace/kiru/explorers/effects')
srv=http.server.ThreadingHTTPServer(('127.0.0.1',8931),handler)
threading.Thread(target=srv.serve_forever,daemon=True).start()
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch(args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'])
        pg=await b.new_page(viewport={'width':1600,'height':980})
        pg.on('pageerror',lambda e:print('PAGEERROR:',e))
        await pg.goto('http://127.0.0.1:8931/index.html?shot=1',wait_until='domcontentloaded')
        await pg.wait_for_timeout(9000)
        print('badge:',await pg.inner_text('#fps'),await pg.inner_text('#ms'))
        await pg.screenshot(path='/home/hatch/workspace/your_files/kiru-explorer-effects.png',timeout=60000)
        print('shot ok'); await b.close()
asyncio.run(main())
