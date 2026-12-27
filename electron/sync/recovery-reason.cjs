"use strict";
// Only locally generated comparisons can provide an operator hint. Never
// copy server errors, keys or row data into the persistent run summary.
const hints=new WeakMap();
function note(error,hint){
  if(typeof hint==="string" && /^[a-z0-9 ,.:()-]{1,220}$/i.test(hint))hints.set(error,hint);
  return error;
}
module.exports={note,read:error=>hints.get(error)};
