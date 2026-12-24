import {generateKeyPairSync, sign} from 'node:crypto';

// A signing key of our own, published the way Google publishes its keys.
const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve: 'P-256'});
const {x, y} = publicKey.export({format: 'jwk'});
const proto = Buffer.concat([Buffer.from([0x12, 6, 8, 3, 16, 2, 24, 2, 0x1a, 32]), Buffer.from(x, 'base64url'), Buffer.from([0x22, 32]), Buffer.from(y, 'base64url')]);
export const keyset = {key: [{keyId: 7, status: 'ENABLED', keyData: {value: proto.toString('base64')}}]};

export function signatureFor(body) {
  return Buffer.concat([Buffer.from([1, 0, 0, 0, 7]), sign('sha256', Buffer.from(body), privateKey)]).toString('base64');
}
