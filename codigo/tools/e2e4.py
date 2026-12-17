import asyncio, zipfile, xml.dom.minidom, openpyxl
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, accept_downloads=True, geolocation={'latitude':-20.486,'longitude':-43.489,'accuracy':5}, permissions=['geolocation'])
        pg=await ctx.new_page()
        pg.on('pageerror', lambda e: print('PAGEERR', e))
        await pg.goto('http://localhost:8765/'); await pg.wait_for_timeout(1500)
        await pg.evaluate("()=>window.__appmap.S.settings.prefix='P'")
        for i,(lit,ln) in enumerate([('Quartzito','120/35'),('Filito <grafitoso> & "xisto"','95/20\n100/22'),('Itabirito','')]):
            await pg.click('#btn-add'); await pg.wait_for_timeout(300)
            await pg.fill('input[name=name]', ['P2','P10','P1'][i])
            await pg.fill('input[name=outcropType]','Corte de estrada')
            await pg.fill('input[name=lithology]',lit)
            await pg.fill('textarea[name=outcrop]','Afloramento alterado,\ncom; ponto e vírgula')
            await pg.fill('textarea[name=ln]',ln); await pg.fill('textarea[name=sn]','210/45')
            await pg.fill('input[name=mineralogy]','qtz, ms, hem')
            if i==0: await pg.screenshot(path='/home/user/shots/9_form2.png', full_page=False)
            await pg.click('button[type=submit]'); await pg.wait_for_timeout(300)
        await pg.click('#btn-menu'); await pg.click('[data-act=export]'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/home/user/shots/10_export.png')
        for bid in ['ex-xlsx','ex-kmz','ex-kml','ex-csv']:
            async with pg.expect_download() as d: await pg.click('#'+bid)
            dl=await d.value; path='/tmp/out_'+dl.suggested_filename; await dl.save_as(path); print(bid, path)
            if bid=='ex-xlsx':
                wb=openpyxl.load_workbook(path); ws=wb.active
                for r in ws.iter_rows(min_row=1,max_row=4,max_col=8,values_only=True): print(r)
            if bid=='ex-kmz':
                z=zipfile.ZipFile(path); k=z.read('doc.kml'); xml.dom.minidom.parseString(k); print('kmz ok', z.namelist(), len(k))
        await b.close()
asyncio.run(main())
