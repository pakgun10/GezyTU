// GezyTU — aset statis berversi (?v=APP_VERSION). Konfirmasi dua langkah untuk aksi berbahaya.
document.querySelectorAll("form[data-konfirmasi]").forEach(function(f){f.addEventListener("submit",function(ev){if(!confirm(f.getAttribute("data-konfirmasi")))ev.preventDefault();});});
