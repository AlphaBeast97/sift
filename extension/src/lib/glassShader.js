// SPDX-License-Identifier: GPL-3.0-or-later
// Derived from Isle (https://github.com/zickrian/isle), GPL-3.0-or-later.
// GLSL sources for the liquid-glass shader effect (see glass.js).

export const UNIFORMS = `
uniform float width;
uniform float height;
uniform float radius;
uniform vec4 fill;
uniform vec3 rimColour;
uniform float saturation;
uniform float lo;
uniform float span;
uniform float gamma;
uniform float deep;
uniform float knee;
uniform float sheen;
uniform float glow;
uniform float reach;
uniform float lens;
uniform float band;
uniform float spread;
uniform float rim;
uniform float rimWidth;
`;

export const FUNCTIONS = `
float siftInner(vec2 p, vec2 size, float radius) {
    vec2 q = abs(p - size * 0.5) - (size * 0.5 - vec2(radius));
    return radius - length(max(q, vec2(0.0))) - min(max(q.x, q.y), 0.0);
}
vec2 siftNormal(vec2 p, vec2 size, float radius) {
    return normalize(vec2(
        siftInner(p + vec2(1.0, 0.0), size, radius) -
            siftInner(p - vec2(1.0, 0.0), size, radius),
        siftInner(p + vec2(0.0, 1.0), size, radius) -
            siftInner(p - vec2(0.0, 1.0), size, radius)) + 1e-5);
}
`;

// Clutter's effect texture is 3 px larger than the actor, 2 of them before it.
const effectPoint = size => `(cogl_tex_coord_in[0].xy * (${size} + 3.0) - 2.0)`;

export const CODE = `
vec2 size = vec2(width, height);
vec2 p = ${effectPoint('size')};
float r = min(radius, min(width, height) * 0.5);
float inner = siftInner(p, size, r);
float body = clamp(inner + 0.5, 0.0, 1.0);

if (lens > 0.0 && inner >= 0.0 && inner < band) {
    vec2 n = siftNormal(p, size, r);
    vec2 shift = n * lens * pow(1.0 - inner / band, 2.0) / (size + 3.0);
    vec2 uv = cogl_tex_coord_in[0].xy;
    vec4 bent = texture2D(cogl_sampler0, uv + shift);
    cogl_color_out = vec4(
        texture2D(cogl_sampler0, uv + shift * (1.0 + spread)).r,
        bent.g,
        texture2D(cogl_sampler0, uv + shift * (1.0 - spread)).b,
        bent.a) * cogl_color_in;
}

float alpha = max(cogl_color_out.a, 0.0001);
vec3 rgb = cogl_color_out.rgb / alpha;
float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
rgb = lo + span * pow(max(luma, 0.0), gamma) *
    (1.0 - deep * smoothstep(knee, 1.0, luma)) +
    (rgb - luma) * span * saturation;
rgb += sheen * (1.0 - clamp(p.y / max(height, 1.0), 0.0, 1.0));
if (inner >= 0.0) {
    rgb += glow * exp(-inner / reach) *
        (0.3 + 0.7 * clamp(p.y / max(height, 1.0), 0.0, 1.0));
}
if (rim > 0.0 && inner >= 0.0 && inner < rimWidth * 8.0) {
    vec2 facing = -siftNormal(p, size, r);
    vec2 light = normalize(vec2(-1.0, -1.25));
    float lit = pow(max(dot(facing, light), 0.0), 1.6) +
        0.6 * pow(max(dot(facing, -light), 0.0), 1.6);
    // The base keeps the long side edges visible on tall panels; the lit term
    // still gathers light at the top-left corner.
    float strength = clamp(rim * (0.5 + 0.6 * lit) *
        (exp(-inner / rimWidth) + 0.3 * exp(-inner / (rimWidth * 3.5))),
        0.0, 1.0);
    rgb = mix(rgb, rimColour, strength);
}
rgb = mix(rgb, fill.rgb, fill.a);
cogl_color_out = vec4(clamp(rgb, 0.0, 1.0), 1.0) * cogl_color_out.a * body;
`;

