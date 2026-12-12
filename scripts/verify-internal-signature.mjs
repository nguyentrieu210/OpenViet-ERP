// Supply a trusted organization's public key independently of the receipt.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const [pdfPath, proofPath, trustedKey] = process.argv.slice(2);
if (!pdfPath || !proofPath || !/^[0-9a-f]{64}$/i.test(trustedKey ?? '')) {
  console.error('node scripts/verify-internal-signature.mjs document.pdf receipt.json PUBLIC_KEY_HEX');
  process.exit(2);
}

try {
  const { proof, payload, snapshot, version } = JSON.parse(await readFile(proofPath, 'utf8'));
  if (typeof payload !== 'string' || proof.public_key !== trustedKey.toLowerCase() ||
      !/^[0-9a-f]{128}$/.test(proof.signature)) throw Error();
  const key = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(trustedKey, 'hex').toString('base64url') },
    format: 'jwk',
  });
  if (!verify(null, Buffer.from(payload, 'utf8'), key, Buffer.from(proof.signature, 'hex'))) throw Error();
  const values = JSON.parse(payload);
  const [scheme, tenant, document, revision, approver, signedAt, digest, hash] = values;
  if (!Array.isArray(values) || values.length !== 8 || scheme !== 'OpenViet.Office.v1' ||
      revision !== version || signedAt !== proof.signed_at || digest !== snapshot ||
      hash !== proof.pdf_sha256 || hash !== createHash('sha256').update(await readFile(pdfPath)).digest('hex')) {
    throw Error();
  }
  console.log(JSON.stringify({ verified: true, tenant, document, revision, approver, signedAt, sha256: hash }, null, 2));
} catch {
  console.error('Không xác minh được. Kiểm tra PDF, chữ ký rời và khóa công khai của tổ chức.');
  process.exitCode = 1;
}
