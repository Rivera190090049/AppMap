import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, permissions=['geolocation'], geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5})
        pg=await ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/home/user/shots/30_empty.png')
        await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.pdf')).blob(); await window.__appmap.importMapFile(new File([b],'Folha Ouro Preto.pdf'));}''')
        await pg.click('.quick[data-type=afloramento]'); await pg.fill('input[name=lithology]','Quartzito'); await pg.click('#pform button[type=submit]'); await pg.wait_for_timeout(300)
        await pg.click('#btn-back'); await pg.wait_for_timeout(1500)
        await pg.screenshot(path='/home/user/shots/31_lib.png')
        await pg.click('.tabbar [data-view=campo]'); await pg.wait_for_timeout(400)
        await pg.screenshot(path='/home/user/shots/32_campo.png')
        await pg.click('.tabbar [data-view=library]'); await pg.click('#open-base'); await pg.wait_for_timeout(500)
        print('map open:', await pg.evaluate("document.getElementById('library').hidden"))
        await b.close()
asyncio.run(main())
