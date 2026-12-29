// Procedural placeholder: an arc-reactor style core built from many separate meshes.
export default function buildModel(THREE) {
  const group = new THREE.Group();
  group.name = 'Sample Reactor';

  const metal = (color, roughness) => new THREE.MeshStandardMaterial({ color, metalness: 0.9, roughness });
  const steel = metal(0x8d99a3, 0.32);
  const dark = metal(0x2b333a, 0.42);
  const copper = metal(0xc9773d, 0.3);
  const glow = new THREE.MeshStandardMaterial({ color: 0x1d5f78, emissive: 0x4fd2ff, emissiveIntensity: 1.3, roughness: 0.3 });

  const add = (name, geometry, material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };
  // Flat ring with real thickness, facing +Z (toward the viewer).
  const plate = (outer, inner, depth) => {
    const shape = new THREE.Shape().absarc(0, 0, outer, 0, Math.PI * 2);
    shape.holes.push(new THREE.Path().absarc(0, 0, inner, 0, Math.PI * 2, true));
    return new THREE.ExtrudeGeometry(shape, {
      depth, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2, curveSegments: 48,
    }).center();
  };
  const disc = (radius, depth, sides = 48) => new THREE.CylinderGeometry(radius, radius, depth, sides).rotateX(Math.PI / 2);

  // Layers, back to front
  add('Back plate', disc(0.92, 0.06), dark, 0, 0, -0.34);
  add('Heat sink', plate(0.8, 0.3, 0.07), steel, 0, 0, -0.22);
  add('Outer housing', plate(1.0, 0.84, 0.22), steel, 0, 0, -0.06);
  add('Light ring', new THREE.TorusGeometry(0.5, 0.045, 16, 64), glow, 0, 0, 0.04);
  const rotor = add('Rotor', plate(0.4, 0.27, 0.06), dark, 0, 0, 0.14);
  add('Core', disc(0.2, 0.12), glow, 0, 0, 0.22);
  const bezel = add('Front bezel', plate(0.3, 0.2, 0.05), steel, 0, 0, 0.31);

  // Rotor teeth are children of the rotor: nested meshes explode correctly too.
  const tooth = new THREE.BoxGeometry(0.05, 0.05, 0.05);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const mesh = new THREE.Mesh(tooth, copper);
    mesh.name = `Rotor tooth ${i + 1}`;
    mesh.position.set(Math.cos(a) * 0.335, Math.sin(a) * 0.335, 0.06);
    mesh.rotation.z = a;
    rotor.add(mesh);
  }

  // Ten copper coils around the light ring, and ten bolts on the housing
  const coil = new THREE.BoxGeometry(0.2, 0.15, 0.17);
  const bolt = disc(0.035, 0.06, 6);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    add(`Coil ${i + 1}`, coil, copper, Math.cos(a) * 0.68, Math.sin(a) * 0.68, 0.02).rotation.z = a;
    const b = a + Math.PI / 10;
    add(`Bolt ${i + 1}`, bolt, dark, Math.cos(b) * 0.92, Math.sin(b) * 0.92, 0.08);
  }

  // Optional per-frame hook (rotate freely; positions belong to the exploded view).
  group.userData.update = (seconds) => {
    rotor.rotation.z = seconds * 0.4;
    bezel.rotation.z = -seconds * 0.2;
  };
  return group;
}
