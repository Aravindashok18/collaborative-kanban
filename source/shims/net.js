export const isIP = (s) => (/^\d+(\.\d+){3}$/.test(s) ? 4 : String(s).includes(':') ? 6 : 0);
export const isIPv4 = (s) => isIP(s) === 4;
export const isIPv6 = (s) => isIP(s) === 6;
export class BlockList { addSubnet() {} check() { return false; } }
export default { isIP, isIPv4, isIPv6, BlockList };
