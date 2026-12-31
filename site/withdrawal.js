(() => {
 const form=document.querySelector('#withdraw-form');
 if(!form)return;
 const $=id=>document.getElementById(id), fields=$('withdraw-fields'), review=$('withdraw-review');
 const submit=$('withdraw-submit'),edit=$('withdraw-edit'),status=$('withdraw-status');
 let declaration=null,id=null,busy=false;
 edit.onclick=()=>{declaration=null;fields.hidden=false;review.hidden=true;edit.hidden=true;submit.textContent='Angaben prüfen';form.elements.name.focus();};
 $('withdraw-print').onclick=()=>window.print();
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(busy)return;
  if(!declaration){
   declaration={name:form.elements.name.value.trim(),email:form.elements.email.value.trim(),contract:form.elements.contract.value.trim()};
   for(const [key,value] of Object.entries(declaration))$('withdraw-'+key).textContent=value;
   fields.hidden=true;review.hidden=false;edit.hidden=false;submit.textContent='Widerruf bestätigen';submit.focus({preventScroll:true});return;
  }
  busy=true;submit.disabled=true;edit.disabled=true;status.textContent='Ihr Widerruf wird übermittelt …';
  id ||= crypto.randomUUID();
  try{
   const response=await fetch(window.STEINWALL.apiUrl.replace(/\/$/,'')+'/withdraw',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...declaration,id,confirm:true})});
   if(!response.ok)throw Error('unavailable');
   const receipt=await response.json();
   const at=new Date(receipt.receivedAt).toLocaleString('de-DE',{timeZone:'Europe/Berlin',dateStyle:'long',timeStyle:'long'});
   $('withdraw-receipt-text').textContent='Eingang: '+at+' (Europe/Berlin). Referenz: '+receipt.id+'.';
   $('withdraw-declaration').textContent='Hiermit widerrufe ich den folgenden Vertrag.\nName: '+declaration.name+'\nBestätigungsadresse: '+declaration.email+'\nVertrag: '+declaration.contract;
   $('withdraw-email-status').textContent=receipt.confirmationEmailSent?'Die Eingangsbestätigung wurde zusätzlich per E-Mail versandt.':'Ihre Erklärung ist gespeichert. Die E-Mail-Zustellung wird erneut versucht. Sie können diese Bestätigung jetzt speichern; bei Fragen schreiben Sie an hello@steinwall.dev.';
   form.hidden=true;$('withdraw-receipt').hidden=false;
  }catch{status.textContent='Die Übermittlung konnte nicht bestätigt werden. Bitte erneut versuchen oder den Widerruf per E-Mail an hello@steinwall.dev senden.';submit.disabled=false;edit.disabled=false;}
  busy=false;
 });
})();
