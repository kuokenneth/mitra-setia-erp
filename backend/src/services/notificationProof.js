const { prisma } = require("../prisma");
const { getObject } = require("./r2Storage");

async function streamToBuffer(stream) {
  if (typeof stream?.transformToByteArray === "function") {
    return Buffer.from(await stream.transformToByteArray());
  }
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function readProof(proof) {
  const match = String(proof?.url || "").match(/^\/api\/uploads\/([^/?#]+)/);
  if (!match || !String(proof?.mimeType || "").startsWith("image/")) return null;
  const file = await prisma.storedFile.findUnique({ where: { id: match[1] } });
  if (!file) return null;
  let content;
  if (file.storageProvider === "R2" && file.storageKey) {
    const object = await getObject(file.storageKey);
    if (!object.Body) return null;
    content = await streamToBuffer(object.Body);
  } else if (file.data) {
    content = Buffer.from(file.data);
  }
  if (!content?.length) return null;
  return { file, content };
}

module.exports = { readProof };
