import { expect, it } from 'vitest';
import { isMetadataAddress } from './blockedRanges.ts';

it('knows the cloud metadata addresses in any spelling, and nothing else of the local network', () => {
  for (const ip of [
    '169.254.169.254',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    'fd00:ec2::254',
    'fd00:0ec2:0:0:0:0:0:254',
    '168.63.129.16',
  ])
    expect(isMetadataAddress(ip), ip).toBe(true);
  // 169.254.1.2 is how a Podman container reaches its host
  for (const ip of ['127.0.0.1', '::1', '192.168.1.5', '169.254.1.2', 'fd00::1', '93.184.216.34', 'x'])
    expect(isMetadataAddress(ip), ip).toBe(false);
});
