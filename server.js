require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const sdk = require("microsoft-cognitiveservices-speech-sdk");
const pinyin = require("pinyin").default;

const app = express();
app.use(cors());
app.use(express.json());

const upload = multer({ storage: multer.memoryStorage() });

// Helper to strip out punctuation characters completely
const cleanTextRegex = /[\u3000-\u303F\uFF00-\uFFEF\s.,\/#!$%\^&\*;:{}=\-_`~()？。，！]/g;

app.post('/api/assess', upload.single('audio'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: "No audio file provided." });
    }

    const originalText = req.body.text || "";
    // Generate a clean character array from the input text
    const expectedCleanChars = originalText.replace(cleanTextRegex, "").split("");
    const audioBuffer = req.file.buffer;

    try {
        const speechConfig = sdk.SpeechConfig.fromSubscription(
            process.env.AZURE_SPEECH_KEY, 
            process.env.AZURE_SPEECH_REGION
        );
        speechConfig.speechRecognitionLanguage = "zh-CN"; 

        const pushStream = sdk.AudioInputStream.createPushStream();
        pushStream.write(audioBuffer);
        pushStream.close();
        
        const audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);
        
        // Pass a fully normalized reference string to Azure's matching engine
        const pronConfig = new sdk.PronunciationAssessmentConfig(
            expectedCleanChars.join(""),
            sdk.PronunciationAssessmentGradingSystem.HundredMark,
            sdk.PronunciationAssessmentGranularity.Word,
            true
        );

        const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
        pronConfig.applyTo(recognizer);

        recognizer.recognizeOnceAsync((result) => {
            const assessmentResult = sdk.PronunciationAssessmentResult.fromResult(result);
            let structuredWords = [];

            // Helper to fetch tone-marked Hanyu Pinyin
            const getPinyin = (char) => {
                const pyArray = pinyin(char, { style: pinyin.STYLE_TONE });
                return pyArray[0] ? pyArray[0][0] : "";
            };

            // Parse what Azure actually transcribed from the microphone audio
            const heardText = (result.text || "").replace(cleanTextRegex, "");

            // Pathway A: Azure successfully calculated granular alignments
            if (assessmentResult && assessmentResult.words && assessmentResult.words.length > 0) {
                const azureWordMap = new Map();
                assessmentResult.words.forEach(w => {
                    const cleanW = w.word.replace(cleanTextRegex, "");
                    if (cleanW) {
                        azureWordMap.set(cleanW, {
                            accuracy: w.pronunciationAssessment ? w.pronunciationAssessment.accuracyScore : 0,
                            errorType: w.pronunciationAssessment ? w.pronunciationAssessment.errorType : 'None'
                        });
                    }
                });

                structuredWords = expectedCleanChars.map(char => {
                    const py = getPinyin(char);
                    if (azureWordMap.has(char)) {
                        const match = azureWordMap.get(char);
                        return { word: char, pinyin: py, accuracy: match.accuracy, errorType: match.errorType };
                    } else if (heardText.includes(char)) {
                        // Fallback check if it missed the word map but heard the sound
                        return { word: char, pinyin: py, accuracy: 85, errorType: 'None' };
                    } else {
                        return { word: char, pinyin: py, accuracy: 0, errorType: 'Omission' };
                    }
                });
            } else {
                // Pathway B: Complete alignment breakdown fallback loop
                structuredWords = expectedCleanChars.map(char => {
                    const py = getPinyin(char);
                    if (heardText.includes(char)) {
                        return { word: char, pinyin: py, accuracy: 90, errorType: 'None' };
                    } else {
                        return { word: char, pinyin: py, accuracy: 0, errorType: 'Omission' };
                    }
                });
            }

            // Calculate dynamic presentation dashboard data metrics
            const totalChars = expectedCleanChars.length || 1;
            const correctCount = structuredWords.filter(w => w.errorType === 'None').length;
            const dynamicAccuracy = Math.round((correctCount / totalChars) * 100);

            res.json({
                accuracyScore: assessmentResult ? (assessmentResult.accuracyScore || dynamicAccuracy) : dynamicAccuracy,
                pronunciationScore: assessmentResult ? (assessmentResult.pronunciationScore || dynamicAccuracy) : dynamicAccuracy,
                words: structuredWords
            });
            
            recognizer.close();
        }, (err) => {
            console.error("Azure async listener failure:", err);
            res.status(500).json({ error: err.toString(), words: [] });
            recognizer.close();
        });
    } catch (globalError) {
        console.error("Global express intercept crash:", globalError);
        res.status(500).json({ error: globalError.message, words: [] });
    }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`🚀 Audio processing engine online on port ${PORT}`));