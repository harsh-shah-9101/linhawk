// SPDX-License-Identifier: GPL-3.0-or-later
//
// Deform effects draw the window outside its own rectangle (the genie
// reaches the dock, wobbly corners swing out). Clutter culls and repaints
// by paint volume, so the effects grow it to cover the whole stage while
// they run; otherwise parts of the animation would be clipped or leave
// trails.

import Graphene from 'gi://Graphene';

export function expandPaintVolumeToStage(actor, volume) {
    if (!actor)
        return true;
    try {
        const [ax, ay] = actor.get_transformed_position();
        const box = new Graphene.Box();
        box.init(
            new Graphene.Point3D({x: -ax, y: -ay, z: 0}),
            new Graphene.Point3D({x: global.stage.width - ax, y: global.stage.height - ay, z: 0}));
        volume.union_box(box);
    } catch (e) {
        console.debug(`LinHawk: could not grow paint volume: ${e.message}`);
    }
    return true;
}
