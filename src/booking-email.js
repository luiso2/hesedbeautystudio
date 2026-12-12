export const validEmail = (address) => typeof address === "string" && address.length <= 150 &&
  /^[^\s@<>,;:"\\()[\]]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(address) &&
  !/[\u0000-\u001f\u007f]|^\.|\.\.|\.$|\.@/.test(address);
