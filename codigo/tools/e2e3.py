import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5}, permissions=['geolocation'])
        pg=await ctx.new_page()
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1500)
        await pg.reload(); await pg.wait_for_timeout(1000)
        await ctx.set_offline(True)
        await pg.reload(); await pg.wait_for_timeout(1500)
        print('offline ok, title:', await pg.title())
        # importar PDF offline (worker do pdf.js vindo do cache)
        r=await pg.evaluate('''async()=>{const b=await (await fetch('teste_utm23s.pdf').catch(()=>null))?.blob(); return !!b}''')
        print('pdf no cache (esperado False):', r)
        await ctx.set_offline(False)
        blob_ok=await pg.evaluate('''async()=>{const r=await fetch('teste_utm23s.pdf'); window.__pdf=await r.blob(); return true}''')
        await ctx.set_offline(True)
        res=await pg.evaluate('''async()=>{await window.__appmap.importMapFile(new File([window.__pdf],'x.pdf')); const S=window.__appmap.S; return [S.current.w,S.current.h, S.tf.toPix(-43.4897817760295,-20.486089187394185)]}''')
        print('pdf offline', res)
        await b.close()
asyncio.run(main())
