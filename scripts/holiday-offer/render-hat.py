"""Run with Blender --background --python render-hat.py -- <output directory> [width]."""
import bpy
import math
import os
import random
import sys
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
out = os.path.abspath(args[0] if args else ".")
width = int(args[1]) if len(args) > 1 else 4096
os.makedirs(out, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
rng = random.Random(1203)
tau = math.tau
sin, cos = math.sin, math.cos

def fabric(name, palette, scale, relief, sheen):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = 0.76
    bsdf.inputs["Sheen Weight"].default_value = sheen
    bsdf.inputs["Sheen Roughness"].default_value = 0.8
    coords = nodes.new("ShaderNodeTexCoord")
    def grain(freq):
        node = nodes.new("ShaderNodeTexNoise")
        node.inputs["Scale"].default_value = freq
        node.inputs["Detail"].default_value = 3
        links.new(coords.outputs["Object"], node.inputs["Vector"])
        return node
    shading = grain(scale)
    ramp = nodes.new("ShaderNodeValToRGB")
    for el, color, stop in zip(ramp.color_ramp.elements, palette, (0.23, 0.77)):
        el.position, el.color = stop, (*color, 1)
    links.new(shading.outputs['Fac'], ramp.inputs['Fac'])
    links.new(ramp.outputs['Color'], bsdf.inputs['Base Color'])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = relief
    bump.inputs["Strength"].default_value = 0.34
    links.new(grain(scale * 8).outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat

velvet = fabric("Garnet velvet", [(0.19, .003, .009), (.36, .006, .014)], 6.0, .009, .16)
velvet.node_tree.nodes.get("Principled BSDF").inputs["Sheen Tint"].default_value = (.48,.05,.07,1)
velvet.node_tree.nodes.get("Principled BSDF").inputs["Specular IOR Level"].default_value = .23
fur = fabric("Natural ivory shearling", [(.53,.43,.32),(.89,.81,.67)], 22, .015, .39)
pile = fabric("Fine guard hairs", [(.65,.54,.43),(.98,.92,.80)], 19, .003, .26)
thread = fabric("Burgundy topstitch", [(.19,.006,.013),(.36,.017,.022)], 18, .003, .15)

def mesh(name, verts, faces, material):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    data.update()
    ob = bpy.data.objects.new(name, data)
    scene.collection.objects.link(ob)
    data.materials.append(material)
    for poly in data.polygons:
        poly.use_smooth = True
    return ob

# Section centers follow the fall of the cloth, independently of the seam folds.
profile = [
 (0,0,.09,.86,.52),(-.025,.01,.26,.94,.60),(-.08,.02,.56,.90,.64),
 (-.10,.04,.88,.73,.52),(-.06,.06,1.16,.57,.43),(.06,.06,1.40,.43,.34),
 (.24,.04,1.54,.32,.25),(.45,-.01,1.54,.235,.19),(.61,-.14,1.38,.17,.14),
 (.73,-.30,1.20,.12,.11),(.80,-.40,1.06,.070,.065),(.84,-.46,.93,.022,.021)]
def section(t):
    u = min(1,max(0,t)) * (len(profile)-1)
    i = min(int(u), len(profile)-2)
    f = u-i
    a,b,c,d = (profile[max(0,min(j,len(profile)-1))] for j in (i-1,i,i+1,i+2))
    return tuple(.5*((2*y)+(-x+z)*f+(2*x-5*y+4*z-w)*f*f+(-x+3*y-3*z+w)*f**3)
                 for x,y,z,w in zip(a,b,c,d))

def crown(a,t):
    x,y,z,rx,ry = section(t)
    prev, nxt = section(t-.001), section(t+.001)
    dx, dz = nxt[0]-prev[0], nxt[2]-prev[2]
    mag = math.hypot(dx,dz)
    # Gathering at the band and two diagonal compression creases across the fold.
    gathers = (0.081*sin(7*a+2*t)+.035*cos(13*a-5*t))*math.exp(-4*t)
    ridge = .048*sin(4*a+7*t)+.027*sin(8*a-9*t)
    fold = -.115*math.exp(-((t-.26-.072*sin(a+.5))/.032)**2) -.10*math.exp(-((t-.51-.10*cos(a-.8))/.040)**2)
    r = 1+gathers+ridge+fold
    return Vector((x+rx*r*cos(a)*dz/mag, y+ry*r*sin(a), z-rx*r*cos(a)*dx/mag))

def band(a,b):
    rib = .014*sin(19*a+1.8*sin(3*b))+.009*cos(31*a-4*b)
    return Vector(((.996+(.132+rib)*cos(b))*cos(a), (.672+(.118+rib)*cos(b))*sin(a),
                   .075+.182*sin(b)+.027*sin(2*a+.25)+.010*sin(7*a+b)))

def ball(a,b):
    r=.203*(1+.052*sin(4*a+2*b)*cos(b)+.035*cos(3*b-1.2*a)*cos(b))
    return Vector((.853+r*cos(b)*cos(a),-.47+r*cos(b)*sin(a),.758+1.06*r*sin(b)))

def surface(name, fn, steps, rows, lo, hi, mat, wrap=False):
    verts=[]; faces=[]
    for j in range(rows if wrap else rows+1):
        b=lo+(hi-lo)*j/rows
        for i in range(steps):
            verts.append(fn(tau*i/steps,b))
    for j in range(rows):
        n=(j+1)%(rows if wrap else rows+1)
        for i in range(steps):
            k=(i+1)%steps
            faces.append((j*steps+i,j*steps+k,n*steps+k,n*steps+i))
    return mesh(name,verts,faces,mat)

surface("Bias-cut velvet shell",crown,150,120,0,1,velvet)
surface("Turned shearling cuff",band,180,52,-math.pi,math.pi,fur,True)
surface("Shearling pom",ball,96,60,-math.pi/2,math.pi/2,fur)

def cuff_fibers(count):
    verts=[]; faces=[]
    for _ in range(count):
        a=rng.random()*tau
        b=rng.uniform(-math.pi,math.pi)
        p=band(a,b)
        tangent=(band(a+.001,b)-band(a-.001,b)).normalized()
        cross=(band(a,b+.001)-band(a,b-.001)).normalized()
        normal=tangent.cross(cross).normalized()
        length=rng.uniform(.018,.056)
        phi=rng.random()*tau
        side=tangent*cos(phi)+cross*sin(phi)
        curl=tangent*cos(phi+1.6)+cross*sin(phi+1.6)
        direction=normal*.72+side*.63
        half=rng.uniform(.0013,.0037)
        start=len(verts)
        for j in range(4):
            t=j/3
            center=p+direction*(t*length)+curl*(length*(.22*sin(t*3.5+phi)*t)) + Vector((.12,0,-.28))*length*t*t
            offset=curl*half*(1-.95*t)
            verts.extend((center-offset,center+offset))
            if j:
                k=start+2*j
                faces.append((k-2,k-1,k+1,k))
    mesh("Ivory cuff fibers",verts,faces,pile)

cuff_fibers(43000)

# Spin short strands of cut wool around shared roots. A tuft bends as a group,
# while its individual fibers crimp and separate toward the light at the tips.
def wool_pom():
    yarn_rng = random.Random(1406)
    down = Vector((0, 0, -1))
    colors = [
        ((.59, .47, .36), (.88, .77, .65)),
        ((.72, .62, .51), (.97, .88, .76)),
        ((.81, .71, .60), (1.00, .94, .84)),
    ]
    yarn = [fabric("Merino wool %d" % i, pair, 12, .002, .45)
            for i, pair in enumerate(colors)]
    data = bpy.data.curves.new("Cut wool and curled flyaways", 'CURVE')
    data.dimensions = '3D'
    data.resolution_u = 1
    data.resolution_v = 0
    data.bevel_depth = .0026
    data.bevel_resolution = 1
    for mat in yarn:
        data.materials.append(mat)

    groups = 148
    golden_angle = math.pi * (3 - math.sqrt(5))
    for i in range(groups):
        z = (i + .5) * 2 / groups - 1
        r = math.sqrt(1-z*z)
        az = golden_angle*i + yarn_rng.uniform(-.044,.044)
        normal = Vector((r*cos(az), r*sin(az), z))
        across = normal.orthogonal().normalized()
        side = normal.cross(across)
        angle = yarn_rng.random()*tau
        lean = (across*cos(angle) + side*sin(angle))*.039
        lean += (down - normal*down.dot(normal))*.035
        length = yarn_rng.uniform(.043, .092)
        for j in range(76):
            angle = yarn_rng.random()*tau
            spread = math.sqrt(yarn_rng.random())
            ray = across*cos(angle) + side*sin(angle)
            root_normal = (normal + ray*(.19*spread)).normalized()
            a = math.atan2(root_normal.y, root_normal.x)
            b = math.asin(root_normal.z)
            p = ball(a,b)
            reach = length*yarn_rng.uniform(.74,1.22)
            fine = j%10 == 0
            if fine:
                reach *= yarn_rng.uniform(1.22,1.55)
            phase = yarn_rng.random()*tau
            wave = yarn_rng.uniform(3.5,7.0)
            thick = yarn_rng.uniform(.60,1.10) * (.45 if fine else 1)
            # A few stray fibers continue past the cut ends of each bundle.
            spline = data.splines.new('POLY')
            spline.material_index = yarn_rng.choices((0,1,2), weights=(1,4,4))[0]
            spline.points.add(7)
            for k, pt in enumerate(spline.points):
                t = k/7
                curl = across*(sin(phase + wave*t) - sin(phase))
                curl += side*(cos(phase + wave*t) - cos(phase))
                pos = (p + root_normal*(reach*t) + lean*(t*t)
                       - ray*(spread*.026*t) + curl*(.007*t) + ray*(.012*t**3))
                pt.co = (*pos, 1)
                pt.radius = thick*(1 - .76*t*t)
    ob = bpy.data.objects.new("Ivory merino pom-pom", data)
    scene.collection.objects.link(ob)

wool_pom()


# A narrow twin needle seam follows the draped surface.
data=bpy.data.curves.new("Hand-finished side seam","CURVE")
data.dimensions='3D'; data.bevel_depth=.0032; data.bevel_resolution=1
for line in (0,.027):
    for i in range(109):
        t=.10+i*.0078
        spline=data.splines.new("POLY"); spline.points.add(2)
        for j,pt in enumerate(spline.points):
            u=t+j*.0023; a=-.71+line+.52*u
            p=crown(a,u); normal=(crown(a+.001,u)-p).cross(crown(a,u+.0005)-p).normalized()
            pt.co=(*(p+normal*.0035),1)
ob=bpy.data.objects.new("Double topstitch",data);scene.collection.objects.link(ob);data.materials.append(thread)

# A small sewn maker's label personalizes the cuff without changing the studio logo.
from mathutils import Matrix
a = -1.79
origin = band(a,0)
across = (band(a+.001,0)-band(a-.001,0)).normalized()
up = Vector((0,0,1))
normal = across.cross(up).normalized()
basis = Matrix((across, normal.cross(across), normal)).transposed()
tag_center = origin + normal*.045
leather = fabric("Oxblood woven label", [(.045,.008,.01),(.095,.021,.022)], 38,.003,.09)
gold = bpy.data.materials.new("Champagne thread"); gold.use_nodes=True
gold_bsdf = gold.node_tree.nodes.get("Principled BSDF")
gold_bsdf.inputs["Base Color"].default_value=(.75,.50,.22,1)
gold_bsdf.inputs["Metallic"].default_value=.60
gold_bsdf.inputs["Roughness"].default_value=.36
bpy.ops.mesh.primitive_cube_add(size=1,location=tag_center)
tag=bpy.context.object;tag.name="Woven label"
tag.dimensions=(.48,.176,.024)
bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
tag.rotation_euler=basis.to_euler();tag.data.materials.append(leather)
bev=tag.modifiers.new("Rounded label corners","BEVEL");bev.width=.012;bev.segments=4
text=bpy.data.curves.new("Studio monogram","FONT");text.body="M | H";text.align_x='CENTER';text.align_y='CENTER'
font="/System/Library/Fonts/Supplemental/Didot.ttc"
if os.path.isfile(font):
    text.font=bpy.data.fonts.load(font)
text.size=.158;text.extrude=.001;text.bevel_depth=.0008
logo=bpy.data.objects.new("Gold monogram",text);scene.collection.objects.link(logo)
logo.location=tag_center+normal*.014;logo.rotation_euler=basis.to_euler();text.materials.append(gold)

def aim(ob,target):
    ob.rotation_euler=(Vector(target)-ob.location).to_track_quat('-Z','Y').to_euler()
def light(name, pos, power, size, rgb):
    data=bpy.data.lights.new(name,'AREA'); data.energy=power;data.shape='DISK';data.size=size;data.color=rgb
    ob=bpy.data.objects.new(name,data);scene.collection.objects.link(ob);ob.location=pos;aim(ob,(0,0,.8))
    return ob

# A small bounce card lifts the ivory tips without flattening the garnet velvet.
bounce = light("Ivory bounce", (-.55,-2.4,3.3), 125, 1.45, (1,.965,.92))
wool = bpy.data.collections.new("Wool bounce receivers")
for name in ("Shearling pom", "Ivory merino pom-pom"):
    wool.objects.link(bpy.data.objects[name])
bounce.light_linking.receiver_collection = wool
light("Large window",(-3,-4,5),370,3.5,(1,.94,.89))
light("Warm rim",(2.4,2.0,3.4),280,2,(1,.84,.68))
light("Fill card",(3,-3,2.4),105,2.6,(.91,.95,1))
world=bpy.data.worlds.new("Studio");scene.world=world;world.use_nodes=True
world.node_tree.nodes['Background'].inputs[0].default_value=(.78,.81,.88,1)
world.node_tree.nodes['Background'].inputs[1].default_value=.27
camera=bpy.data.cameras.new('Product camera');ob=bpy.data.objects.new('Product camera',camera)
scene.collection.objects.link(ob);scene.camera=ob
ob.location=(.65,-7,2.35);aim(ob,(.065,0,.80));camera.type='ORTHO';camera.ortho_scale=2.78
# Sample visible surface depth in the same orthographic projection for the web mesh.
# Extend the nearest valid depth into the transparent fringe to keep fibers attached.
from collections import deque
cols, rows = 73, 61
rotation = ob.rotation_euler.to_quaternion()
right, up, back = [rotation @ Vector(axis) for axis in [(1,0,0),(0,1,0),(0,0,1)]]
center = Vector((.065,0,.80))
bpy.context.view_layer.update()
graph = bpy.context.evaluated_depsgraph_get()
depth = [None] * (cols * rows)
queue = deque()
for j in range(rows):
    for i in range(cols):
        origin = (center + back * 5 + right * ((i/(cols-1)-.5)*camera.ortho_scale)
                  + up*((.5-j/(rows-1))*camera.ortho_scale*.82))
        hit, point, *_ = scene.ray_cast(graph, origin, -back, distance=10)
        if hit:
            idx = j*cols+i
            depth[idx] = max(0,min(255,round(128+100*(point-center).dot(back))))
            queue.append((i,j))
while queue:
    i,j=queue.popleft()
    for x,y in [(i-1,j),(i+1,j),(i,j-1),(i,j+1)]:
        if 0<=x<cols and 0<=y<rows and depth[y*cols+x] is None:
            depth[y*cols+x] = depth[j*cols+i]
            queue.append((x,y))
with open(os.path.join(out,"hat-depth.bin"),"wb") as file:
    file.write(bytes([cols,rows])+bytes(depth))
scene.render.engine='CYCLES';scene.cycles.samples=20 if width>=2000 else 8
scene.cycles.use_denoising=True;scene.cycles.transparent_max_bounces=4
if os.environ.get('HAT_USE_METAL') == '1':
    devices=bpy.context.preferences.addons['cycles'].preferences
    devices.compute_device_type='METAL'
    devices.refresh_devices()
    if any(d.type=='METAL' for d in devices.devices):
        for device in devices.devices:
            device.use=device.type=='METAL'
        scene.cycles.device='GPU'
scene.render.resolution_x=width;scene.render.resolution_y=round(width*0.82);scene.render.resolution_percentage=100
scene.render.film_transparent=True;scene.render.image_settings.color_mode='RGBA';scene.render.image_settings.file_format='PNG'
scene.render.filepath=os.path.join(out,f"studio-hat-{width}.png")
bpy.ops.render.render(write_still=True)
