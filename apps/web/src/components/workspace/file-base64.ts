export async function encodeUpload(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length; offset += 24576)
    chunks.push(btoa(String.fromCharCode(...data.subarray(offset, offset + 24576))));
  return chunks.join('');
}
