export const PowerDockPcb = () => (
  <board width="22mm" height="32mm" layers={2} title="Arahin 12V-to-5V Power Dock">
    <schematicsheet name="Main" displayName="Arahin 12V-to-5V Power Dock" sheetIndex={0} />

    {/* Power and ground rail declarations */}
    <net name="VIN_12V" isPowerNet nominalTraceWidth={0.4} />
    <net name="V_FUSED" isPowerNet nominalTraceWidth={0.4} />
    <net name="V_PROT" isPowerNet nominalTraceWidth={0.4} />
    <net name="SW" nominalTraceWidth={0.35} />
    <net name="SHDN" nominalTraceWidth={0.25} />
    <net name="DOCK_EN" nominalTraceWidth={0.25} />
    <net name="VOUT_5V" isPowerNet nominalTraceWidth={0.4} />
    <net name="GND" isGroundNet nominalTraceWidth={0.3} />

    {/* 4x M2.5 corner mounting / potting holes */}
    <hole name="H1" diameter="2.7mm" pcbX={-8.5} pcbY={13.5} />
    <hole name="H2" diameter="2.7mm" pcbX={8.5} pcbY={13.5} />
    <hole name="H3" diameter="2.7mm" pcbX={-8.5} pcbY={-13.5} />
    <hole name="H4" diameter="2.7mm" pcbX={8.5} pcbY={-13.5} />

    {/* Section 1: 12V Motorcycle ACC Input & Stator Transient Protection */}
    <pinheader
      name="J1"
      pinCount={2}
      pitch="2.54mm"
      gender="male"
      footprint="pinrow2_p2.54mm"
      showSilkscreenPinLabels={true}
      pinLabels={["VIN_12V", "GND"]}
      schSheetName="Main"
      schWidth={1.1}
      schX={-8.5}
      schY={1}
      pcbX={0}
      pcbY={12.5}
      connections={{
        pin1: "net.VIN_12V",
        pin2: "net.GND",
      }}
    />

    <fuse
      name="F1"
      footprint="1206"
      currentRating="1A"
      voltageRating="30V"
      supplierPartNumbers={{ jlcpcb: ["C7542958"] }}
      schSheetName="Main"
      schX={-6}
      schY={2}
      pcbX={-3.5}
      pcbY={8.5}
      pcbRotation={180}
      connections={{
        pin1: "net.VIN_12V",
        pin2: "net.V_FUSED",
      }}
    />

    <diode
      name="D1"
      footprint="sma_anodepin2"
      variant="schottky"
      supplierPartNumbers={{ jlcpcb: ["C50645"] }}
      schSheetName="Main"
      schX={-3.5}
      schY={2}
      pcbX={-4.5}
      pcbY={4.8}
      pcbRotation={180}
      connections={{
        anode: "net.V_FUSED",
        cathode: "net.V_PROT",
      }}
    />

    <diode
      name="D2"
      footprint="sma_anodepin2"
      variant="tvs"
      supplierPartNumbers={{ jlcpcb: ["C908771"] }}
      schSheetName="Main"
      schX={-1.5}
      schY={0}
      schRotation={90}
      pcbX={4.5}
      pcbY={4.8}
      pcbRotation={0}
      connections={{
        cathode: "net.V_PROT",
        anode: "net.GND",
      }}
    />

    <capacitor
      name="C1"
      capacitance="10uF"
      maxVoltageRating="50V"
      footprint="1206"
      supplierPartNumbers={{ jlcpcb: ["C13585"] }}
      schSheetName="Main"
      schX={0.5}
      schY={0}
      schRotation={270}
      pcbX={0}
      pcbY={1.5}
      pcbRotation={180}
      connections={{
        pin1: "net.V_PROT",
        pin2: "net.GND",
      }}
    />

    <capacitor
      name="C2"
      capacitance="100nF"
      maxVoltageRating="50V"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C14663"] }}
      schSheetName="Main"
      schX={2.0}
      schY={0}
      schRotation={270}
      pcbX={4.8}
      pcbY={-0.5}
      pcbRotation={90}
      connections={{
        pin1: "net.V_PROT",
        pin2: "net.GND",
      }}
    />

    {/* Section 2: LMR16006XDDCR 60V Automotive Buck Regulator */}
    <resistor
      name="R_EN"
      resistance="100k"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C25803"] }}
      schSheetName="Main"
      schX={10.5}
      schY={-1.5}
      schRotation={270}
      pcbX={4.2}
      pcbY={-4.2}
      pcbRotation={-90}
      connections={{
        pin1: "net.V_PROT",
        pin2: "net.SHDN",
      }}
    />

    <resistor
      name="R_BASE"
      resistance="220k"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C22961"] }}
      schSheetName="Main"
      schX={8.5}
      schY={-3.2}
      schRotation={270}
      pcbX={7.8}
      pcbY={1.1}
      pcbRotation={-90}
      connections={{
        pin1: "net.V_PROT",
        pin2: "net.DOCK_EN",
      }}
    />

    <transistor
      name="Q1"
      type="npn"
      manufacturerPartNumber="MMBT3904"
      footprint="sot23"
      supplierPartNumbers={{ jlcpcb: ["C20526"] }}
      pinLabels={{
        pin1: "base",
        pin2: "emitter",
        pin3: "collector",
      }}
      schSheetName="Main"
      schX={10.5}
      schY={-3.8}
      pcbX={7.0}
      pcbY={-9.8}
      pcbRotation={90}
      connections={{
        collector: "net.SHDN",
        emitter: "net.GND",
        base: "net.DOCK_EN",
      }}
    />

    <chip
      name="U1"
      manufacturerPartNumber="LMR16006XDDCR"
      footprint="sot23_6"
      supplierPartNumbers={{ jlcpcb: ["C87080"] }}
      pinLabels={{
        pin1: "CB",
        pin2: "GND",
        pin3: "FB",
        pin4: "SHDN",
        pin5: "VIN",
        pin6: "SW",
      }}
      pinAttributes={{
        VIN: { requiresPower: true },
        GND: { requiresGround: true },
        CB: { mustBeConnected: true },
        FB: { mustBeConnected: true },
        SHDN: { mustBeConnected: true },
        SW: { providesPower: true },
      }}
      schSheetName="Main"
      schX={8.5}
      schY={0}
      pcbX={0}
      pcbY={-3.5}
      connections={{
        VIN: "net.V_PROT",
        GND: "net.GND",
        SW: "net.SW",
        FB: "net.FB",
        SHDN: "net.SHDN",
      }}
    />

    <capacitor
      name="C3"
      capacitance="100nF"
      maxVoltageRating="50V"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C14663"] }}
      schSheetName="Main"
      schX={9.8}
      schY={1.5}
      pcbX={0}
      pcbY={-0.8}
      connections={{
        pin2: "net.SW",
      }}
    />

    <trace name="T_CB" from=".C3 > .pin1" to="U1.CB" />

    <diode
      name="D3"
      footprint="sma_anodepin2"
      variant="schottky"
      supplierPartNumbers={{ jlcpcb: ["C50645"] }}
      schSheetName="Main"
      schX={12.5}
      schY={-2.03}
      schRotation={90}
      pcbX={7.8}
      pcbY={-4.0}
      pcbRotation={-90}
      connections={{
        anode: "net.GND",
        cathode: "net.SW",
      }}
    />

    <inductor
      name="L1"
      inductance="10uH"
      maxCurrentRating="900mA"
      footprint="1210"
      supplierPartNumbers={{ jlcpcb: ["C90321"] }}
      schSheetName="Main"
      schX={14.0}
      schY={1}
      pcbX={3.0}
      pcbY={-8.0}
      connections={{
        pin1: "net.SW",
        pin2: "net.VOUT_5V",
      }}
    />

    {/* Section 3: Feedback Divider (Vout = 0.765V * (1 + 54.9k/10k) ~= 4.97V) & Output */}
    <resistor
      name="R1"
      resistance="54.9k"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C23077"] }}
      schSheetName="Main"
      schX={5.8}
      schY={0.5}
      schRotation={270}
      pcbX={-4.8}
      pcbY={-6.4}
      pcbRotation={90}
      connections={{
        pin1: "net.VOUT_5V",
        pin2: "net.FB",
      }}
    />

    <resistor
      name="R2"
      resistance="10k"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C25804"] }}
      schSheetName="Main"
      schX={5.8}
      schY={-2.0}
      schRotation={270}
      pcbX={-4.8}
      pcbY={-2.8}
      pcbRotation={90}
      connections={{
        pin1: "net.FB",
        pin2: "net.GND",
      }}
    />

    <capacitor
      name="C4"
      capacitance="22uF"
      maxVoltageRating="25V"
      footprint="1206"
      supplierPartNumbers={{ jlcpcb: ["C12891"] }}
      schSheetName="Main"
      schX={15.8}
      schY={0}
      schRotation={270}
      pcbX={-4.0}
      pcbY={-9.8}
      connections={{
        pin1: "net.VOUT_5V",
        pin2: "net.GND",
      }}
    />

    <capacitor
      name="C5"
      capacitance="100nF"
      maxVoltageRating="50V"
      footprint="0603"
      supplierPartNumbers={{ jlcpcb: ["C14663"] }}
      schSheetName="Main"
      schX={17.2}
      schY={0}
      schRotation={270}
      pcbX={3.5}
      pcbY={-10.8}
      pcbRotation={180}
      connections={{
        pin1: "net.VOUT_5V",
        pin2: "net.GND",
      }}
    />

    <pinheader
      name="J2"
      pinCount={3}
      pitch="2.54mm"
      gender="male"
      footprint="pinrow3_p2.54mm"
      showSilkscreenPinLabels={true}
      pinLabels={["VOUT_5V", "GND", "DOCK_EN"]}
      schSheetName="Main"
      schWidth={1.1}
      schX={18.8}
      schY={0}
      pcbX={0}
      pcbY={-13.5}
      connections={{
        pin1: "net.VOUT_5V",
        pin2: "net.GND",
        pin3: "net.DOCK_EN",
      }}
    />

    {/* Bottom ground plane */}
    <copperpour connectsTo="net.GND" layer="bottom" clearance="0.2mm" />
  </board>
)

export default PowerDockPcb
