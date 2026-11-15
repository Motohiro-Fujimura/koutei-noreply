/*!
 * タスク進行ボード（埋め込みウィジェット）
 * 依存ライブラリなし。/index.html の #kanban-app 内から読み込まれる想定。
 *
 * 保存先について:
 *   既定ではブラウザの localStorage にのみ保存します（このブラウザだけの保存で、
 *   他の人や他の端末とは共有されません）。複数人でデータを共有したい場合は、
 *   下部の「サーバー連携ポイント」を参照し、makeLocalStore() を
 *   自社サーバーの API を呼び出す実装に置き換えてください。
 */
(function(){
  "use strict";

  var STAGES = [
    { key:"todo",      label:"未対応", note:"note-1" },
    { key:"doing",     label:"対応中", note:"note-2" },
    { key:"submitted", label:"対応済み", note:"note-3" },
    { key:"verified",  label:"確認済み", note:"note-4" },
    { key:"done",      label:"完了",   note:"note-5" }
  ];
  var STAGE_INDEX = {};
  STAGES.forEach(function(s,i){ STAGE_INDEX[s.key]=i; });

  var boardEl = document.getElementById("kb-board");
  var statusLine = document.getElementById("kb-statusLine");
  var overlay = document.getElementById("kb-overlay");
  var form = document.getElementById("kb-taskForm");
  var modalTitle = document.getElementById("kb-modalTitle");
  var modalSub = document.getElementById("kb-modalSub");
  var deleteBtn = document.getElementById("kb-deleteBtn");
  var clearSampleBtn = document.getElementById("kb-clearSampleBtn");

  var fStage = document.getElementById("kb-fStage");
  STAGES.forEach(function(s){
    var o = document.createElement("option");
    o.value = s.key; o.textContent = s.label;
    fStage.appendChild(o);
  });

  var tasks = [];          // ローカルキャッシュ: {id, ...data}
  var editingId = null;    // null = 新規作成
  var creatingStage = STAGES[0].key;
  var store = null;        // initStore() で設定される

  function fmtHours(n){
    var v = Number(n);
    if(!isFinite(v)) v = 0;
    return v.toFixed(2);
  }
  function diffOf(t){
    return (Number(t.actualHours)||0) - (Number(t.plannedHours)||0);
  }
  function fmtDate(d){
    if(!d) return "—";
    var p = d.split("-");
    if(p.length===3) return p[1]+"/"+p[2];
    return d;
  }
  function fmtDateTime(dt){
    if(!dt) return "—";
    var parts = dt.split("T");
    if(parts.length!==2) return dt;
    var d = parts[0].split("-");
    return (d.length===3? d[1]+"/"+d[2]:parts[0]) + " " + parts[1];
  }
  function escapeHtml(s){
    return String(s==null?"":s).replace(/[&<>"']/g, function(c){
      return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c];
    });
  }
  function tiltFor(id){
    var h=0;
    for(var i=0;i<id.length;i++){ h = (h*31 + id.charCodeAt(i)) % 1000; }
    return ((h/1000)*2.4 - 1.2).toFixed(2)+"deg";
  }

  // ---------------- rendering ----------------
  function render(){
    boardEl.innerHTML = "";
    var anySample = false;

    STAGES.forEach(function(stage){
      var col = document.createElement("div");
      col.className = "column";
      col.dataset.stage = stage.key;

      var head = document.createElement("div");
      head.className = "col-head";
      head.innerHTML =
        '<span class="col-dot" style="background:var(--'+stage.note+'-tag)"></span>' +
        '<span class="col-title">'+stage.label+'</span>' +
        '<span class="col-count" id="kb-count-'+stage.key+'">0</span>' +
        '<button class="col-add" title="このステータスにタスクを追加" data-stage="'+stage.key+'">＋</button>';
      col.appendChild(head);

      var body = document.createElement("div");
      body.className = "col-body";
      body.dataset.stage = stage.key;
      col.appendChild(body);

      boardEl.appendChild(col);
    });

    var byStage = {};
    STAGES.forEach(function(s){ byStage[s.key] = []; });
    tasks.forEach(function(t){
      if(t.isSample) anySample = true;
      (byStage[t.stage] || byStage.todo).push(t);
    });
    Object.keys(byStage).forEach(function(k){
      byStage[k].sort(function(a,b){ return (a.order||0) - (b.order||0); });
    });

    STAGES.forEach(function(stage, sIdx){
      var body = boardEl.querySelector('.col-body[data-stage="'+stage.key+'"]');
      var list = byStage[stage.key];
      document.getElementById("kb-count-"+stage.key).textContent = list.length;
      if(list.length===0){
        var empty = document.createElement("div");
        empty.className = "col-empty";
        empty.textContent = "タスクなし";
        body.appendChild(empty);
      }
      list.forEach(function(t){
        body.appendChild(renderCard(t, sIdx));
      });
    });

    clearSampleBtn.hidden = !anySample;
    wireDragAndDrop();
  }

  function renderCard(t, sIdx){
    var card = document.createElement("div");
    card.className = "card";
    card.draggable = true;
    card.dataset.id = t.id;
    card.style.setProperty("--card-bg","var(--"+STAGES[sIdx].note+"-bg)");
    card.style.setProperty("--tag","var(--"+STAGES[sIdx].note+"-tag)");
    card.style.setProperty("--tag-ink","var(--"+STAGES[sIdx].note+"-tag-ink)");
    card.style.setProperty("--tilt", tiltFor(t.id));

    var d = diffOf(t);
    var diffClass = d>0 ? "diff-pos" : (d<0 ? "diff-neg" : "diff-zero");
    var diffText = (d>0?"+":"") + fmtHours(d) + "h";

    card.innerHTML =
      '<div class="card-top">'+
        '<span class="case-type">'+escapeHtml(t.caseType||"—")+'</span>'+
        (t.isSample? '<span class="case-sample">サンプル</span>':'')+
      '</div>'+
      '<div class="case-name">'+escapeHtml(t.caseName||"(案件名未設定)")+'</div>'+
      '<div class="task-name">'+escapeHtml(t.task||"")+'</div>'+
      '<div class="fields">'+
        field("予定納期", fmtDate(t.dueDate))+
        field("予定工数", fmtHours(t.plannedHours)+"h", true)+
        field("予定担当者", t.plannedAssignee||"—")+
        field("実担当者", t.actualAssignee||"—")+
        field("開始日時", fmtDateTime(t.startAt))+
        field("終了日時", fmtDateTime(t.endAt))+
        field("実工数", fmtHours(t.actualHours)+"h", true)+
        field("予実差異工数", diffText, true, diffClass)+
      '</div>'+
      '<div class="card-actions">'+
        '<button class="move-btn" data-act="prev" '+(sIdx===0?"disabled":"")+' title="前の段階に戻す">◀</button>'+
        '<button class="edit-btn" data-act="edit">編集</button>'+
        '<button class="move-btn" data-act="next" '+(sIdx===STAGES.length-1?"disabled":"")+' title="次の段階に進める">▶</button>'+
      '</div>';

    card.querySelector('[data-act="edit"]').addEventListener("click", function(e){
      e.stopPropagation();
      openEdit(t.id);
    });
    card.querySelector('[data-act="prev"]').addEventListener("click", function(e){
      e.stopPropagation();
      moveStage(t.id, -1);
    });
    card.querySelector('[data-act="next"]').addEventListener("click", function(e){
      e.stopPropagation();
      moveStage(t.id, 1);
    });
    return card;
  }

  function field(label, value, mono, extraClass){
    return '<div class="field'+(extraClass? " "+extraClass:"")+'">'+
      '<span class="l">'+label+'</span>'+
      '<span class="v'+(mono?" mono":"")+'">'+escapeHtml(value)+'</span>'+
    '</div>';
  }

  // ---------------- drag & drop ----------------
  function wireDragAndDrop(){
    var cards = boardEl.querySelectorAll(".card");
    cards.forEach(function(card){
      card.addEventListener("dragstart", function(e){
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", card.dataset.id);
      });
      card.addEventListener("dragend", function(){
        card.classList.remove("dragging");
      });
    });

    var bodies = boardEl.querySelectorAll(".col-body");
    bodies.forEach(function(body){
      body.addEventListener("dragover", function(e){
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        body.classList.add("drag-over");
      });
      body.addEventListener("dragleave", function(e){
        if(e.target === body) body.classList.remove("drag-over");
      });
      body.addEventListener("drop", function(e){
        e.preventDefault();
        body.classList.remove("drag-over");
        var id = e.dataTransfer.getData("text/plain");
        if(!id) return;
        var targetStage = body.dataset.stage;
        var order = computeDropOrder(body, targetStage, e.clientY, id);
        applyMove(id, targetStage, order);
      });
    });
  }

  function computeDropOrder(body, stageKey, clientY, excludeId){
    var siblings = tasks
      .filter(function(t){ return t.stage===stageKey && t.id!==excludeId; })
      .sort(function(a,b){ return (a.order||0)-(b.order||0); });
    if(siblings.length===0) return 0;

    var cardEls = Array.prototype.slice.call(body.querySelectorAll('.card[data-id]'))
      .filter(function(el){ return el.dataset.id!==excludeId; });

    var insertBeforeIdx = cardEls.length;
    for(var i=0;i<cardEls.length;i++){
      var r = cardEls[i].getBoundingClientRect();
      if(clientY < r.top + r.height/2){ insertBeforeIdx = i; break; }
    }
    if(insertBeforeIdx===0){
      return siblings[0].order - 1;
    }
    if(insertBeforeIdx>=siblings.length){
      return siblings[siblings.length-1].order + 1;
    }
    var before = siblings[insertBeforeIdx-1].order;
    var after = siblings[insertBeforeIdx].order;
    return (before+after)/2;
  }

  function applyMove(id, targetStage, order){
    var t = tasks.find(function(x){ return x.id===id; });
    if(!t) return;
    if(t.stage===targetStage && t.order===order) return;
    t.stage = targetStage; t.order = order;
    render();
    store.update(id, { stage: targetStage, order: order });
  }

  function moveStage(id, delta){
    var t = tasks.find(function(x){ return x.id===id; });
    if(!t) return;
    var idx = STAGE_INDEX[t.stage] + delta;
    if(idx<0 || idx>=STAGES.length) return;
    var targetStage = STAGES[idx].key;
    var siblings = tasks.filter(function(x){ return x.stage===targetStage; });
    var maxOrder = siblings.reduce(function(m,x){ return Math.max(m, x.order||0); }, -1);
    applyMove(id, targetStage, maxOrder+1);
  }

  // ---------------- modal ----------------
  function openCreate(stageKey){
    editingId = null;
    creatingStage = stageKey || STAGES[0].key;
    modalTitle.textContent = "新規タスク";
    modalSub.textContent = "「"+labelOf(creatingStage)+"」に追加します";
    deleteBtn.hidden = true;
    form.reset();
    fStage.value = creatingStage;
    document.getElementById("kb-fPlannedHours").value = "0";
    document.getElementById("kb-fActualHours").value = "0";
    updateDiffReadout();
    overlay.hidden = false;
    document.getElementById("kb-fCaseType").focus();
  }

  function openEdit(id){
    var t = tasks.find(function(x){ return x.id===id; });
    if(!t) return;
    editingId = id;
    modalTitle.textContent = "タスクを編集";
    modalSub.textContent = t.isSample ? "サンプルタスクです。編集すると通常のタスクになります。" : "";
    deleteBtn.hidden = false;
    document.getElementById("kb-fCaseType").value = t.caseType||"";
    document.getElementById("kb-fCaseName").value = t.caseName||"";
    document.getElementById("kb-fTask").value = t.task||"";
    fStage.value = t.stage;
    document.getElementById("kb-fDueDate").value = t.dueDate||"";
    document.getElementById("kb-fPlannedHours").value = fmtHours(t.plannedHours);
    document.getElementById("kb-fActualHours").value = fmtHours(t.actualHours);
    document.getElementById("kb-fPlannedAssignee").value = t.plannedAssignee||"";
    document.getElementById("kb-fActualAssignee").value = t.actualAssignee||"";
    document.getElementById("kb-fStartAt").value = t.startAt||"";
    document.getElementById("kb-fEndAt").value = t.endAt||"";
    updateDiffReadout();
    overlay.hidden = false;
  }

  function labelOf(stageKey){
    var s = STAGES.find(function(x){ return x.key===stageKey; });
    return s? s.label : stageKey;
  }

  function closeModal(){
    overlay.hidden = true;
    editingId = null;
  }

  function updateDiffReadout(){
    var p = parseFloat(document.getElementById("kb-fPlannedHours").value)||0;
    var a = parseFloat(document.getElementById("kb-fActualHours").value)||0;
    var d = a-p;
    var el = document.getElementById("kb-diffReadout");
    el.textContent = (d>0?"+":"") + fmtHours(d) + "h";
    el.style.color = d>0 ? "var(--danger)" : (d<0 ? "var(--good)" : "var(--ink-dim)");
  }

  document.getElementById("kb-fPlannedHours").addEventListener("input", updateDiffReadout);
  document.getElementById("kb-fActualHours").addEventListener("input", updateDiffReadout);
  document.getElementById("kb-newTaskBtn").addEventListener("click", function(){ openCreate(STAGES[0].key); });
  document.getElementById("kb-cancelBtn").addEventListener("click", closeModal);
  overlay.addEventListener("click", function(e){ if(e.target===overlay) closeModal(); });
  document.addEventListener("keydown", function(e){ if(e.key==="Escape" && !overlay.hidden) closeModal(); });

  boardEl.addEventListener("click", function(e){
    var addBtn = e.target.closest(".col-add");
    if(addBtn) openCreate(addBtn.dataset.stage);
  });

  form.addEventListener("submit", function(e){
    e.preventDefault();
    var data = {
      caseType: document.getElementById("kb-fCaseType").value.trim(),
      caseName: document.getElementById("kb-fCaseName").value.trim(),
      task: document.getElementById("kb-fTask").value.trim(),
      stage: fStage.value,
      dueDate: document.getElementById("kb-fDueDate").value,
      plannedHours: parseFloat(document.getElementById("kb-fPlannedHours").value)||0,
      actualHours: parseFloat(document.getElementById("kb-fActualHours").value)||0,
      plannedAssignee: document.getElementById("kb-fPlannedAssignee").value.trim(),
      actualAssignee: document.getElementById("kb-fActualAssignee").value.trim(),
      startAt: document.getElementById("kb-fStartAt").value,
      endAt: document.getElementById("kb-fEndAt").value,
      isSample: false
    };
    if(editingId){
      var t = tasks.find(function(x){ return x.id===editingId; });
      Object.assign(t, data);
      render();
      store.update(editingId, data);
    } else {
      var siblings = tasks.filter(function(x){ return x.stage===data.stage; });
      var maxOrder = siblings.reduce(function(m,x){ return Math.max(m, x.order||0); }, -1);
      data.order = maxOrder+1;
      store.add(data);
    }
    closeModal();
  });

  deleteBtn.addEventListener("click", function(){
    if(!editingId) return;
    if(!confirm("このタスクを削除しますか？")) return;
    var id = editingId;
    tasks = tasks.filter(function(x){ return x.id!==id; });
    render();
    closeModal();
    store.remove(id);
  });

  clearSampleBtn.addEventListener("click", function(){
    if(!confirm("サンプルタスクをすべて削除しますか？")) return;
    var toRemove = tasks.filter(function(t){ return t.isSample; }).map(function(t){ return t.id; });
    tasks = tasks.filter(function(t){ return !t.isSample; });
    render();
    toRemove.forEach(function(id){ store.remove(id); });
  });

  // ---------------- sample data (initial state only) ----------------
  var SAMPLES = [
    { caseType:"新規開発", caseName:"サンプル案件A", task:"要件ヒアリング資料の作成", stage:"todo",
      dueDate: isoDatePlus(5), plannedHours:4, actualHours:0,
      plannedAssignee:"佐藤", actualAssignee:"", startAt:"", endAt:"", isSample:true, order:0 },
    { caseType:"保守運用", caseName:"サンプル案件B", task:"月次バッチ処理の不具合調査", stage:"doing",
      dueDate: isoDatePlus(2), plannedHours:6, actualHours:3.5,
      plannedAssignee:"鈴木", actualAssignee:"鈴木", startAt:isoDateTimeMinus(3), endAt:"", isSample:true, order:0 },
    { caseType:"新規開発", caseName:"サンプル案件C", task:"画面デザインのレビュー対応", stage:"submitted",
      dueDate: isoDatePlus(1), plannedHours:3, actualHours:3.75,
      plannedAssignee:"田中", actualAssignee:"田中", startAt:isoDateTimeMinus(2), endAt:isoDateTimeMinus(1), isSample:true, order:0 },
    { caseType:"改善提案", caseName:"サンプル案件D", task:"帳票出力の高速化検証", stage:"verified",
      dueDate: isoDatePlus(-1), plannedHours:8, actualHours:6.5,
      plannedAssignee:"高橋", actualAssignee:"高橋", startAt:isoDateTimeMinus(5), endAt:isoDateTimeMinus(2), isSample:true, order:0 },
    { caseType:"保守運用", caseName:"サンプル案件E", task:"年次棚卸データの反映確認", stage:"done",
      dueDate: isoDatePlus(-3), plannedHours:2, actualHours:2,
      plannedAssignee:"伊藤", actualAssignee:"伊藤", startAt:isoDateTimeMinus(6), endAt:isoDateTimeMinus(5), isSample:true, order:0 }
  ];
  function isoDatePlus(days){
    var d = new Date(); d.setDate(d.getDate()+days);
    return d.toISOString().slice(0,10);
  }
  function isoDateTimeMinus(days){
    var d = new Date(); d.setDate(d.getDate()-days);
    return d.toISOString().slice(0,16);
  }

  // ---------------- storage: localStorage (browser-local only) ----------------
  //
  // ▼ サーバー連携ポイント ▼
  // 複数人・複数端末でタスクを共有したい場合は、この makeLocalStore() を、
  // 自社サーバーのAPI（例: GET/POST/PUT/DELETE /api/tasks）を呼び出す
  // 実装に差し替えてください。store は以下の3メソッドだけを提供すれば
  // 他のコードは一切変更不要です。
  //   store.add(data)          … 新規タスクを保存する
  //   store.update(id, data)   … 既存タスクを更新する
  //   store.remove(id)         … タスクを削除する
  // 読み込み時に render() を一度呼び、tasks 配列を最新化してください。
  function makeLocalStore(){
    var KEY = "kanbanEmbedTasksV1";
    function load(){
      try{
        var raw = localStorage.getItem(KEY);
        return raw ? JSON.parse(raw) : null;
      }catch(e){ return null; }
    }
    function save(){
      try{ localStorage.setItem(KEY, JSON.stringify(tasks)); }catch(e){}
    }
    var existing = load();
    if(existing && existing.length){
      tasks = existing;
    } else {
      tasks = SAMPLES.map(function(s,i){ return Object.assign({id:"local-"+i+"-"+Date.now()}, s); });
      save();
    }
    render();
    statusLine.textContent = "この端末（ブラウザ）に保存されます";
    return {
      add: function(data){
        var id = "local-"+Date.now()+"-"+Math.random().toString(36).slice(2,7);
        tasks.push(Object.assign({id:id}, data));
        save(); render();
      },
      update: function(id, data){
        var t = tasks.find(function(x){ return x.id===id; });
        if(t) Object.assign(t, data);
        save(); render();
      },
      remove: function(id){
        tasks = tasks.filter(function(x){ return x.id!==id; });
        save(); render();
      }
    };
  }

  function boot(){
    store = makeLocalStore();
  }

  boot();
})();
