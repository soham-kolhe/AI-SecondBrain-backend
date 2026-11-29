const { AzureChatOpenAI, AzureOpenAIEmbeddings } = require("@langchain/openai");

const defaultMaxTokens = parseInt(process.env.AZURE_CHAT_MAX_TOKENS || "2000", 10);
const paperMaxTokens = parseInt(process.env.AZURE_PAPER_MAX_TOKENS || "4000", 10);

const chatModel = new AzureChatOpenAI({
  azureOpenAIApiKey: process.env.AZURE_CHAT_KEY,
  azureOpenAIApiInstanceName: process.env.AZURE_CHAT_INSTANCE,
  azureOpenAIApiEndpoint: `https://${process.env.AZURE_CHAT_INSTANCE}.cognitiveservices.azure.com/`,
  azureOpenAIApiDeploymentName: process.env.AZURE_CHAT_DEPLOYMENT,
  azureOpenAIApiVersion: process.env.AZURE_CHAT_VERSION,
  maxTokens: defaultMaxTokens,
});

// Dedicated model instance for /paper with raised token cap
const paperChatModel = new AzureChatOpenAI({
  azureOpenAIApiKey: process.env.AZURE_CHAT_KEY,
  azureOpenAIApiInstanceName: process.env.AZURE_CHAT_INSTANCE,
  azureOpenAIApiEndpoint: `https://${process.env.AZURE_CHAT_INSTANCE}.cognitiveservices.azure.com/`,
  azureOpenAIApiDeploymentName: process.env.AZURE_CHAT_DEPLOYMENT,
  azureOpenAIApiVersion: process.env.AZURE_CHAT_VERSION,
  maxTokens: paperMaxTokens,
});

const embeddings = new AzureOpenAIEmbeddings({
  azureOpenAIApiKey: process.env.AZURE_EMBEDDING_KEY,
  azureOpenAIApiInstanceName: process.env.AZURE_EMBEDDING_INSTANCE,
  azureOpenAIApiEndpoint: `https://${process.env.AZURE_EMBEDDING_INSTANCE}.cognitiveservices.azure.com/`,
  azureOpenAIApiEmbeddingsDeploymentName: process.env.AZURE_EMBEDDING_DEPLOYMENT,
  azureOpenAIApiVersion: process.env.AZURE_EMBEDDING_VERSION,
});

module.exports = {
  chatModel,
  paperChatModel,
  embeddings,
};
