// Embedded in the ONLYOFFICE system plugin. callCommand serializes its function
// into the editor, so its only input is Asc.scope. Never interpolate document text.
export const onlyOfficeLocateScript = String.raw`
  var locateGeneration = 0;
  function locateText(msg) {
    var generation = ++locateGeneration;
    if (syncTimer) clearTimeout(syncTimer);
    pendingFromClick = false;
    lastEmittedSel = "";

    function finish(found, method, snippet) {
      if (generation !== locateGeneration) return;
      emitToHost({
        type: "locate-result", requestId: msg.requestId || "", blockId: msg.blockId || null,
        found: found, method: method, matchedSnippet: snippet || ""
      });
    }
    // Retain the old command for slides, restore-position and older editors.
    function search(i) {
      if (generation !== locateGeneration) return;
      var snippets = msg.snippets;
      if (!Array.isArray(snippets) || i >= snippets.length) return finish(false, "search");
      var q = String(snippets[i] || "").trim();
      if (!q) return search(i + 1);
      try {
        window.Asc.plugin.executeMethod("SearchNext", [{ searchString: q, matchCase: false }, true], function(found) {
          if (found) finish(true, "search", q);
          else search(i + 1);
        });
      } catch (_) { finish(false, "search"); }
    }

    var target = msg.paragraph;
    if (!target || !Array.isArray(target.texts) || !target.texts.length ||
        typeof window.Asc.plugin.callCommand !== "function") return search(0);
    try {
      window.Asc.scope = { locateTarget: target };
      window.Asc.plugin.callCommand(function() {
        try {
          if (typeof Api === "undefined" || typeof Api.GetDocument !== "function") return "unsupported";
          var doc = Api.GetDocument();
          if (!doc || typeof doc.GetAllParagraphs !== "function") return "unsupported";
          var target = Asc.scope.locateTarget;
          function norm(text) {
            return String(text || "").replace(/[\s\u200b-\u200d\ufeff]+/g, "");
          }
          var forms = target.texts.map(norm).filter(Boolean);
          if (!forms.length) return "miss";
          var prev = (target.prev || []).map(norm);
          var next = (target.next || []).map(norm);
          var quote = norm(target.quote);
          var paragraphs = doc.GetAllParagraphs() || [];
          var lines = [], hits = [];
          for (var i = 0; i < paragraphs.length; i++) {
            var p = paragraphs[i];
            var text = norm(p && p.GetText ? p.GetText() : "");
            lines.push(text);
            if (text && forms.indexOf(text) >= 0) hits.push(i);
          }
          if (!hits.length) return "miss";
          function neighbor(index, step) {
            for (var j = index + step; j >= 0 && j < lines.length; j += step) {
              if (lines[j]) return lines[j];
            }
            return "";
          }
          var best = -1, score = -1, tied = false;
          for (var k = 0; k < hits.length; k++) {
            var at = hits[k];
            var rank = (prev.indexOf(neighbor(at, -1)) >= 0 ? 1 : 0)
                     + (next.indexOf(neighbor(at, 1)) >= 0 ? 1 : 0)
                     + (quote && lines[at] === quote ? 1 : 0);
            if (rank > score) { best = at; score = rank; tied = false; }
            else if (rank === score) tied = true;
          }
          if (tied) return "ambiguous";
          var match = paragraphs[best];
          if (!match || typeof match.Select !== "function") return "unsupported";
          if (match.Select() === false) return "miss";
          return "selected";
        } catch (_) { return "unsupported"; }
      }, false, false, function(status) {
        if (status === "selected") finish(true, "paragraph");
        else if (status === "ambiguous") finish(false, "ambiguous");
        else search(0);
      });
    } catch (_) { search(0); }
  }
`;
