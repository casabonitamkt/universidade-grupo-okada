'use strict';

async function sendNotification(subscription,payload,options){
  const {sendNotification}=await import('web-push');
  return sendNotification(subscription,payload,options);
}

module.exports={sendNotification};
