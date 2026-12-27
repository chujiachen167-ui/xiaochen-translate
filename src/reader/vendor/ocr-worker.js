// One-shot, local OCR. No external code, remote model discovery or persistent image cache.
'use strict';

importScripts('./ocr/tesseract-core-simd-lstm.js');

async function languageData(code) {
  const res = await fetch(new URL('./ocr/' + code + '.traineddata.gz', self.location.href));
  if (!res.ok) throw new Error('Language unavailable');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 31 || bytes[1] !== 139) return bytes; // A development server may already decompress the file.
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

self.onmessage = async ({data}) => {
  try {
    const {language,selected}=data;
    const jobs=data.jobs || [data];
    if (!['eng','jpn','jpn_vert','chi_sim'].includes(language) ||
        !Array.isArray(jobs) || jobs.length<1 || jobs.length>80 ||
        jobs.reduce((n,j)=>n+j.width*j.height,0)>8_000_000 ||
        jobs.some(j=>!(j.width>0 && j.height>0 && j.rgba.length===j.width*j.height*4))) throw new Error('Invalid OCR job');
    let index=0;
    const [core, model] = await Promise.all([
      TesseractCore({
        locateFile: path => new URL('./ocr/' + path, self.location.href).href,
        // The 4.x models include compatibility options for the retired legacy recognizer.
        printErr: msg => { if (!String(msg).startsWith('Warning: Parameter not found:')) console.warn(msg); },
        TesseractProgress: p => {if (jobs.length===1) postMessage({progress:0.3+0.65*p/100});}
      }),
      languageData(language)
    ]);
    postMessage({progress: 0.22});
    core.FS.writeFile(language + '.traineddata', model);
    const api = new core.TessBaseAPI();
    // A short final line can be discarded by block layout analysis.
    const mode = language === 'jpn_vert' ? '5' : data.singleLine && language==='eng' ? '13' : selected ? '6' : '11';
    core.FS.writeFile('/options', 'tessedit_pageseg_mode ' + mode + '\nuser_defined_dpi 250\n');
    if (api.Init(null, language, 1, '/options') !== 0) throw new Error('Cannot load model');

    // PGM avoids re-encoding a JPEG/PNG or relying on private Emscripten heap bindings.
    const results=[];
    for (const {width,height,rgba} of jobs) {
      const header = new TextEncoder().encode('P5\n' + width + ' ' + height + '\n255\n');
      const pixels = new Uint8Array(header.length + width * height);
      pixels.set(header);
      for (let i = 0; i < width * height; i++) {
        const start = i * 4;
        pixels[header.length + i] = (77 * rgba[start] + 150 * rgba[start+1] + 29 * rgba[start+2]) >> 8;
      }
      core.FS.writeFile('/input', pixels);
      if (api.SetImageFile(1, 0) !== 0) throw new Error('Cannot load image');
      if (api.Recognize(null) !== 0) throw new Error('Recognition failed');
      results.push(api.GetTSVText());
      postMessage({progress:.3+.68*(++index/jobs.length)});
    }
    api.End();
    postMessage({tsv:data.jobs ? results : results[0]});
  } catch {
    postMessage({error:'本地识别失败，请缩小识别范围或改用手动录入。'});
  }
};
