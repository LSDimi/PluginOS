// The JS source injected into every execute_figma script. Runs in Figma's plugin sandbox.
// `var PluginOS` is local to the script's function, so each script keeps its
// own helpers (and its own progress sender) even when scripts overlap.
export const PRELUDE_SOURCE = `// --- PluginOS prelude ---
var PluginOS = (function(){
  var P = {};
  P.version = '__PRELUDE_VERSION__';

  P.createStyledText = async function(opts) {
    if (!opts.textStyleId && (!opts.family || opts.size == null)) {
      throw new Error('[PluginOS.createStyledText] requires textStyleId or (family + size)');
    }
    var weight = opts.weight || 'Regular';
    if (opts.family) {
      await figma.loadFontAsync({ family: opts.family, style: weight });
    }
    var node = figma.createText();
    if (opts.textStyleId) {
      await node.setTextStyleIdAsync(opts.textStyleId);
    } else {
      node.fontName = { family: opts.family, style: weight };
      node.fontSize = opts.size;
    }
    node.characters = opts.characters;
    if (opts.fillStyleId) {
      await node.setFillStyleIdAsync(opts.fillStyleId);
    }
    if (opts.name) node.name = opts.name;
    return node;
  };

  P.bindSpacing = async function(node, vars) {
    if (!vars) return;
    if (!node || !('layoutMode' in node) || node.layoutMode === 'NONE') return;
    function pick(specific, axis, all) {
      if (specific) return specific;
      if (axis) return axis;
      if (all) return all;
      return null;
    }
    var pairs = [
      ['paddingTop', pick(vars.paddingTop, vars.paddingY, vars.padding)],
      ['paddingBottom', pick(vars.paddingBottom, vars.paddingY, vars.padding)],
      ['paddingLeft', pick(vars.paddingLeft, vars.paddingX, vars.padding)],
      ['paddingRight', pick(vars.paddingRight, vars.paddingX, vars.padding)],
      ['itemSpacing', vars.itemSpacing || null],
    ];
    for (var i = 0; i < pairs.length; i++) {
      var field = pairs[i][0];
      var v = pairs[i][1];
      if (v) node.setBoundVariable(field, v);
    }
  };

  P.combineAsVariantsTiled = function(cells, parent, opts) {
    opts = opts || {};
    var cols = opts.cols || Math.ceil(Math.sqrt(cells.length));
    var gutter = opts.gutter == null ? 16 : opts.gutter;
    var layoutMode = opts.layoutMode || 'HORIZONTAL';
    var wrap = opts.wrap !== false;
    var set = figma.combineAsVariants(cells, parent);
    set.layoutMode = layoutMode;
    if (wrap) set.layoutWrap = 'WRAP';
    set.itemSpacing = gutter;
    set.counterAxisSpacing = gutter;
    set.primaryAxisSizingMode = 'FIXED';
    set.counterAxisSizingMode = 'AUTO';
    var width = opts.width;
    if (width == null) {
      var cellW = cells[0] && cells[0].width ? cells[0].width : 0;
      width = cols * cellW + (cols - 1) * gutter + 32;
    }
    set.resize(width, set.height || 100);
    return set;
  };

  P.tileTopLevel = function(page, opts) {
    opts = opts || {};
    var cols = opts.cols || 4;
    var gutter = opts.gutter == null ? 64 : opts.gutter;
    var origin = opts.origin || { x: 0, y: 0 };
    var i = 0;
    var rowH = 0;
    var cursorX = origin.x;
    var cursorY = origin.y;
    return function place(node) {
      var col = i % cols;
      if (col === 0 && i > 0) {
        cursorY += rowH + gutter;
        cursorX = origin.x;
        rowH = 0;
      }
      node.x = cursorX;
      node.y = cursorY;
      page.appendChild(node);
      cursorX += node.width + gutter;
      if (node.height > rowH) rowH = node.height;
      i++;
    };
  };

  P.layoutSpaceBetween = function(frame, opts) {
    if (!frame) throw new Error('[PluginOS.layoutSpaceBetween] frame is required');
    opts = opts || {};
    frame.primaryAxisAlignItems = 'MIN';
    var growChild = opts.growChild;
    if (!growChild && opts.children) {
      var kids = opts.children;
      if (kids.length >= 3) growChild = kids[Math.floor(kids.length / 2)];
      else if (kids.length === 2) growChild = kids[kids.length - 1];
    }
    if (!growChild) throw new Error('[PluginOS.layoutSpaceBetween] no growChild resolvable');
    var isVertical = frame.layoutMode === 'VERTICAL';
    if (growChild.type === 'TEXT') {
      if (isVertical) growChild.layoutSizingVertical = 'FILL';
      else growChild.layoutSizingHorizontal = 'FILL';
    } else {
      growChild.layoutGrow = 1;
    }
  };

  // Reports progress on a long script. The plugin passes this script's own
  // sender as the \`__pluginosProgress\` parameter (silent unless the daemon
  // asked for progress); an older plugin passes none, so this is a no-op.
  P.progress = (done, total, message) => {
    if (typeof __pluginosProgress === 'function') __pluginosProgress(done, total, message);
  };

  // Pages are lazy in Figma: load them with loadAsync (never loadAllPagesAsync).
  P.allPages = async () => {
    var pages = figma.root.children;
    for (var i = 0; i < pages.length; i++) await pages[i].loadAsync();
    return pages;
  };
  P.pageByName = async (name) => {
    var want = String(name).toLowerCase();
    var pages = figma.root.children;
    for (var i = 0; i < pages.length; i++) {
      if (String(pages[i].name).toLowerCase() === want) {
        await pages[i].loadAsync();
        return pages[i];
      }
    }
    return null;
  };

  // --- New-surface helpers (Motion, Draw, shaders). Each throws
  // PLUGINOS_UNSUPPORTED when the API is missing or runtime-gated. ---
  function unsupported(what) {
    throw new Error('PLUGINOS_UNSUPPORTED: ' + what);
  }

  P.motion = {
    styles: async function() {
      if (!figma.motion || typeof figma.motion.figmaAnimationStyles !== 'function') {
        unsupported('figma.motion is not available (Motion is off or not in this editor)');
      }
      var v = figma.motion.figmaAnimationStyles();
      var list = v && typeof v.then === 'function' ? await v : v;
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var nm = String(list[i].name);
        var at = nm.indexOf('motion.preset_name.');
        out.push({ styleId: list[i].styleId, name: list[i].name, short: at === 0 ? nm.slice(19) : nm });
      }
      return out;
    },
    // Offsets are in seconds: step 80 ms gives 0, 0.08, 0.16, ...
    stagger: function(nodes, styleId, stepMs) {
      if (!figma.motion) unsupported('figma.motion is not available (Motion is off or not in this editor)');
      for (var v = 0; v < nodes.length; v++) {
        if (typeof nodes[v].applyAnimationStyle !== 'function') {
          unsupported('applyAnimationStyle is not available on ' + nodes[v].type);
        }
      }
      for (var i = 0; i < nodes.length; i++) {
        nodes[i].applyAnimationStyle(styleId, { timelineOffset: (i * stepMs) / 1000 });
      }
      return nodes.length;
    },
  };

  P.draw = {
    repeat: function(nodes, opts) {
      if (typeof figma.transformGroup !== 'function') unsupported('figma.transformGroup is not available');
      if (!nodes || !nodes.length) throw new Error('PLUGINOS_INVALID: repeat needs at least one node');
      for (var n = 0; n < nodes.length; n++) {
        if (!nodes[n] || !nodes[n].parent) throw new Error('PLUGINOS_INVALID: repeat node ' + n + ' has no parent');
      }
      opts = opts || {};
      var radial = opts.type === 'radial';
      var mod = {
        type: 'REPEAT',
        repeatType: radial ? 'RADIAL' : 'LINEAR',
        count: opts.count == null ? 3 : opts.count,
        unitType: 'PIXELS',
        offset: opts.spacing == null ? (radial ? 100 : 16) : opts.spacing,
      };
      if (!radial) mod.axis = 'HORIZONTAL';
      var first = nodes[0];
      var parent = first.parent;
      var index = parent && parent.children ? parent.children.indexOf(first) : 0;
      return figma.transformGroup(nodes, parent, index < 0 ? 0 : index, [mod]);
    },
    taper: function(node, both) {
      if (!node || !('variableWidthStrokeProperties' in node)) {
        unsupported('variable-width strokes are not available on ' + (node && node.type));
      }
      node.variableWidthStrokeProperties = { widthProfile: both ? 'MIRRORED_TAPER' : 'TAPER' };
    },
  };

  P.shader = {
    // Imports first (required), then assigns by the shader's type.
    apply: async function(node, shaderId, props) {
      if (typeof figma.importShaderById !== 'function') unsupported('shaders are not available');
      var shader = await figma.importShaderById(shaderId);
      var properties = {};
      var defs = (shader && shader.propertyDefinitions) || {};
      var byName = {};
      var names = [];
      for (var did in defs) {
        byName[defs[did].name] = did;
        names.push(defs[did].name);
      }
      var src = props || {};
      for (var k in src) {
        var key;
        if (Object.prototype.hasOwnProperty.call(defs, k)) key = k;
        else if (Object.prototype.hasOwnProperty.call(byName, k)) key = byName[k];
        else unsupported("unknown shader property '" + k + "'; known: " + names.join(', '));
        properties[key] = src[k];
      }
      var entry = { type: 'SHADER', id: shaderId, visible: true, properties: properties };
      if (shader && shader.type === 'fill') {
        await node.setFillsAsync(node.fills === figma.mixed ? [entry] : (node.fills || []).concat([entry]));
      } else {
        node.effects = (node.effects || []).concat([{ type: 'SHADER', id: shaderId, visible: true, properties: properties }]);
      }
    },
  };

  globalThis.PluginOS = P;
  return P;
})();
// --- end prelude ---
`;
