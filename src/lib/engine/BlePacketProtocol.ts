import type { ManeuverType, TbtGuidanceState } from './types';

export const MANEUVER_OPCODES: Record<ManeuverType, number> = {
  STRAIGHT: 0x01,
  TURN_LEFT: 0x02,
  TURN_RIGHT: 0x03,
  TURN_SLIGHT_LEFT: 0x04,
  TURN_SLIGHT_RIGHT: 0x05,
  TURN_SHARP_LEFT: 0x06,
  TURN_SHARP_RIGHT: 0x07,
  UTURN_LEFT: 0x08,
  UTURN_RIGHT: 0x09,
  ROUNDABOUT: 0x0A,
  RAMP_LEFT: 0x0B,
  RAMP_RIGHT: 0x0C,
  FORK_LEFT: 0x0D,
  FORK_RIGHT: 0x0E,
  MERGE: 0x0F,
  DEPART: 0x10,
  DESTINATION: 0x11,
};

export class BlePacketProtocol {
  /**
   * Encodes Turn-by-Turn navigation state into an ultra-compact binary packet (5 to 29 bytes).
   *
   * Byte 0:    Maneuver Opcode (uint8)
   * Byte 1-2:  Distance to maneuver in meters (uint16 big-endian, max 65535m)
   * Byte 3:    Lane Bitmask (uint8: bits 0..7 indicate recommended lanes)
   * Byte 4:    Road Name Length (uint8, N bytes, max 24)
   * Byte 5..:  Road Name ASCII/UTF-8 bytes (clean street name, no verbose text)
   */
  static encodeTbtPacket(state: TbtGuidanceState | null): Uint8Array {
    if (!state || !state.currentStep) {
      return new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00]); // 0x00 = No active maneuver
    }

    const maneuverOpcode = MANEUVER_OPCODES[state.currentStep.maneuver] || 0x01;
    const distanceMeters = Math.min(65535, Math.max(0, Math.round(state.distanceToManeuverMeters)));

    // Lane bitmask (e.g. 3 lanes, lane 3 recommended -> bit 2 = 1 -> 0b00000100 = 0x04)
    let laneBitmask = 0;
    if (state.currentStep.lanes && state.showLanes) {
      state.currentStep.lanes.slice(0, 8).forEach((lane, idx) => {
        if (lane.isRecommended) {
          laneBitmask |= (1 << idx);
        }
      });
    }

    // Clean road name (no verbose instruction prefix, max 24 chars)
    const rawName = state.currentStep.streetName || '';
    const cleanRoadName = rawName === 'Unnamed Road'
      ? ''
      : rawName
          .replace(/^(Head|Turn left onto|Turn right onto|Belok kiri|Belok kanan)\s*/i, '')
          .trim()
          .slice(0, 24);

    const encoder = new TextEncoder();
    const roadNameBytes = encoder.encode(cleanRoadName);

    const packet = new Uint8Array(5 + roadNameBytes.length);
    packet[0] = maneuverOpcode;
    packet[1] = (distanceMeters >> 8) & 0xff; // High byte
    packet[2] = distanceMeters & 0xff;        // Low byte
    packet[3] = laneBitmask;
    packet[4] = roadNameBytes.length;
    packet.set(roadNameBytes, 5);

    return packet;
  }
}
