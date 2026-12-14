import {build} from 'esbuild'
import {readFileSync,existsSync,mkdirSync,cpSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const reports=existsSync('evidence/explorers')?'evidence':'..'
const available=existsSync(reports+'/explorers/explorers.mjs')
const client=await build({
  bundle:true,platform:'browser',minify:true,write:false,outdir:'dist/client',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"',__HOSTED__:'true'},
  stdin:{resolveDir:process.cwd(),loader:'tsx',contents:
   "import {createRoot} from 'react-dom/client'; import App from './client/App';createRoot(document.getElementById('root')).render(<App />)"}
})
function source(suffix){return client.outputFiles.find(f=>f.path.endsWith(suffix)).text}
const files={
  '/':['text/html','<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Overlap · Find a time together</title><link rel="stylesheet" href="/app.css"><script defer src="/app.js"></script></head><body><div id="root"></div><noscript>Enable JavaScript to organize a poll.</noscript></body></html>'],
  '/app.css':['text/css',source('.css')],
  '/app.js':['text/javascript',source('.js')]
}
if(available) {
  const {page}=await import(pathToFileURL(resolve(reports,'explorers/explorers.mjs')).href)
  function report(path){
    const name=reports+'/'+path+'.json'
    return existsSync(name)?JSON.parse(readFileSync(name,'utf8')):null
  }
  const gateway='gateway/results/experiments/'
  files['/gateway']=['text/html',page('gateway',report(gateway+'benchmark'),report(gateway+'k6'))]
  files['/workflow']=['text/html',page('workflow',report('workflow/results/benchmark'))]
}
await build({entryPoints:['server/worker.ts'],bundle:true,format:'esm',platform:'neutral',
  target:'es2022',outfile:'dist/server/index.js',define:{FILES:JSON.stringify(files)}})
mkdirSync('dist/drizzle',{recursive:true})
cpSync('drizzle','dist/drizzle',{recursive:true})
if(existsSync('.openai/hosting.json'))cpSync('.openai/hosting.json','dist/.openai/hosting.json')
console.log('Built',Object.keys(files).join(', '))
