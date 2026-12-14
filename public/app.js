// GezyTU — aset statis berversi (?v=APP_VERSION). Konfirmasi dua langkah untuk aksi berbahaya.
document.querySelectorAll("form[data-konfirmasi]").forEach(function(f){f.addEventListener("submit",function(ev){if(!confirm(f.getAttribute("data-konfirmasi")))ev.preventDefault();});});

// Tombol mata lihat/sembunyikan kata sandi (0.1.1) — delegasi klik,
// markup tombolnya PW_EYE_BUTTON di src/views.ts (sama dengan
// GezyLogin 1.39.1). Nilai tidak berubah, fokus tetap di field.
document.addEventListener("mousedown",function(e){
  // Cegah fokus pindah ke tombol mata: fokus tetap di field sandi.
  if(e.target.closest&&e.target.closest("[data-pw-toggle]"))e.preventDefault();
});
document.addEventListener("click",function(e){
  var btn=e.target.closest?e.target.closest("[data-pw-toggle]"):null;
  if(!btn)return;
  var wrap=btn.closest(".pw-wrap");
  var input=wrap?wrap.querySelector("input[data-pw-field]"):null;
  if(!input)return;
  var start=null,end=null;
  try{start=input.selectionStart;end=input.selectionEnd;}catch(err){}
  var show=input.type==="password";
  input.type=show?"text":"password";
  var label=show?"Sembunyikan kata sandi":"Tampilkan kata sandi";
  btn.setAttribute("aria-label",label);
  btn.setAttribute("title",label);
  btn.setAttribute("aria-pressed",show?"true":"false");
  btn.querySelector(".pw-eye-open").hidden=show;
  btn.querySelector(".pw-eye-closed").hidden=!show;
  input.focus();
  try{if(start!==null)input.setSelectionRange(start,end);}catch(err){}
});
